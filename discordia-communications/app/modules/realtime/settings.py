"""Own membership-authorized settings scopes on the existing Gateway socket.

Settings revisions describe metadata, never access. Each process keeps only its
local subscribers and asks Servers for current membership before sending a hint.
Pending admissions and notices share a scope lock so ready establishes the baseline
first; retiring a scope invalidates every outstanding result for that incarnation.
"""

import asyncio
import logging
from contextlib import suppress
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Literal
from uuid import UUID

from fastapi import WebSocket, WebSocketDisconnect
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from app.integrations.channel_access import ChannelAccessUnavailable, ChannelAccessVerifier
from app.integrations.schemas import ServerNavigationAccessDecision, _parse_canonical_uuid

if TYPE_CHECKING:
    from app.modules.realtime.manager import ConnectionManager

logger = logging.getLogger(__name__)


class SettingsCommand(BaseModel):
    """Select scopes without allowing client identity or authorization hints."""

    model_config = ConfigDict(extra="forbid")
    type: Literal["server.settings.subscribe.v1", "server.settings.unsubscribe.v1"]
    server_ids: list[UUID] = Field(min_length=1, max_length=100)

    @field_validator("server_ids", mode="before")
    @classmethod
    def _unique_scopes(cls, value: object) -> list[UUID]:
        """Validate the complete canonical batch before any reservation is changed."""
        if not isinstance(value, list):
            raise ValueError("Expected server IDs")
        parsed = [_parse_canonical_uuid(item) for item in value]
        if len(set(parsed)) != len(parsed):
            raise ValueError("Duplicate server IDs")
        return parsed


@dataclass
class _Scope:
    """Retain one admission generation and the highest unsent metadata revision."""

    server_id: UUID
    user_id: UUID
    session_id: UUID
    membership_id: UUID | None = None
    revision: int = 0
    pending: int = 0
    ready: bool = False
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    task: asyncio.Task[None] | None = None


class SettingsSubscriptions:
    """Coordinate up to 500 active or pending server scopes per socket.

    Unlike navigation's selected-server watch, visible metadata needs additive
    scopes. Tasks belong to this coordinator so the reader can accept unsubscribe
    while Servers is slow. Object identity fences cancelled/replaced admissions,
    while exact membership IDs prevent departure/rejoin from reviving old scopes.
    """

    def __init__(self, manager: "ConnectionManager", verifier: ChannelAccessVerifier) -> None:
        self.manager = manager
        self.verifier = verifier
        self.scopes: dict[WebSocket, dict[UUID, _Scope]] = {}
        self.bound = False
        self._slots = asyncio.Semaphore(8)
        self._tasks: set[asyncio.Task[None]] = set()

    def _current(self, websocket: WebSocket, scope: _Scope) -> bool:
        """Fence results after queue loss, unsubscribe, replacement or identity loss."""
        return (
            self.bound
            and self.scopes.get(websocket, {}).get(scope.server_id) is scope
            and self.manager.identity_for(websocket) == (scope.user_id, scope.session_id)
        )

    def _retire(self, websocket: WebSocket, server_id: UUID) -> _Scope | None:
        """Remove the generation before cancelling its outstanding admission."""
        scopes = self.scopes.get(websocket, {})
        scope = scopes.pop(server_id, None)
        if not scopes:
            self.scopes.pop(websocket, None)
        if scope and scope.task and scope.task is not asyncio.current_task():
            scope.task.cancel()
        return scope

    def disconnect(self, websocket: WebSocket) -> None:
        """Synchronously withdraw every generation before external cleanup awaits."""
        for server_id in list(self.scopes.get(websocket, {})):
            self._retire(websocket, server_id)

    def sockets_for_server(self, server_id: UUID) -> set[WebSocket]:
        """Include pending scopes in existing server-lifecycle socket selection."""
        return {ws for ws, scopes in self.scopes.items() if server_id in scopes}

    async def _close_socket(self, websocket: WebSocket) -> None:
        """Fence identity immediately, then close and release shared socket resources."""
        self.disconnect(websocket)
        self.manager.forget_identity(websocket)
        with suppress(TimeoutError, WebSocketDisconnect, RuntimeError, OSError):
            async with asyncio.timeout(4):
                await websocket.close(code=1011)
        await self.manager.disconnect(websocket)

    async def _send(
        self, websocket: WebSocket, value: dict[str, object], scope: _Scope | None = None
    ) -> bool:
        """Bound shared-lock acquisition and writing, rechecking generation inside it.

        Checking only before waiting for the writer could leak a late notice after
        unsubscribe. Failed writes retire the whole socket, including other feeds.
        """
        try:
            async with asyncio.timeout(4), self.manager.write_lock_for(websocket):
                if self.manager.identity_for(websocket) is None:
                    return False
                if scope is not None and not self._current(websocket, scope):
                    return False
                if scope is not None:
                    deleted = await self.manager.server_is_deleted(scope.server_id)
                    if (
                        deleted
                        or self.manager.server_is_suspended(scope.server_id)
                        or not self._current(websocket, scope)
                    ):
                        return False
                await websocket.send_json(value)
            return True
        except (TimeoutError, WebSocketDisconnect, RuntimeError, OSError):
            await self._close_socket(websocket)
            return False

    async def _error(self, websocket: WebSocket, code: str, server_id: UUID | None = None) -> None:
        """Expose stable failure feedback without provider details or denial reasons."""
        frame: dict[str, object] = {
            "type": "error",
            "code": code,
            "message": "Settings unavailable",
        }
        if server_id is not None:
            frame["server_id"] = str(server_id)
        await self._send(websocket, frame)

    async def command(self, websocket: WebSocket, data: dict[str, object]) -> None:
        """Validate and reserve the entire batch before scheduling any admission."""
        try:
            command = SettingsCommand.model_validate(data)
        except ValidationError:
            await self._error(websocket, "validation_error")
            return
        existing = self.scopes.get(websocket, {})
        subscribing = command.type == "server.settings.subscribe.v1"
        if subscribing and len(existing.keys() | set(command.server_ids)) > 500:
            await self._error(websocket, "validation_error")
            return
        if not subscribing:
            for server_id in command.server_ids:
                self._retire(websocket, server_id)
            for server_id in command.server_ids:
                await self._send(
                    websocket,
                    {"type": "server.settings.unsubscribed.v1", "server_id": str(server_id)},
                )
            return
        identity = self.manager.identity_for(websocket)
        if identity is None:
            return
        if not self.bound:
            for server_id in command.server_ids:
                await self._error(websocket, "delivery_unavailable", server_id)
            return
        for server_id in command.server_ids:
            previous = self._retire(websocket, server_id)
            scope = _Scope(server_id, *identity, pending=previous.pending if previous else 0)
            self.scopes.setdefault(websocket, {})[server_id] = scope
            scope.task = asyncio.create_task(self._admit(websocket, scope))
            self._tasks.add(scope.task)
            scope.task.add_done_callback(self._admission_done)

    def _admission_done(self, task: asyncio.Task[None]) -> None:
        """Observe owned task failures without logging provider payloads or credentials."""
        self._tasks.discard(task)
        if not task.cancelled() and (failure := task.exception()) is not None:
            logger.warning("Settings admission cleanup failed: %s", type(failure).__name__)

    async def _decision(self, scope: _Scope) -> ServerNavigationAccessDecision | None:
        """Bound all settings provider calls and reject old-provider revision gaps."""
        async with self._slots:
            decision = await self.verifier.get_navigation_membership(scope.user_id, scope.server_id)
        if decision is not None and decision.settings_version is None:
            raise ChannelAccessUnavailable("Settings admission revision unavailable")
        return decision

    async def _allowed(
        self, websocket: WebSocket, scope: _Scope, decision: ServerNavigationAccessDecision | None
    ) -> bool:
        """Reconcile only access fences, then recheck incarnation and terminal state."""
        if not self._current(websocket, scope):
            return False
        if decision is not None:
            await self.manager.observe_server_access_grant(
                scope.server_id, int(decision.access_version)
            )
        deleted = await self.manager.server_is_deleted(scope.server_id)
        if not self._current(websocket, scope):
            return False
        allowed = (
            decision is not None
            and (scope.membership_id is None or decision.membership_id == scope.membership_id)
            and not self.manager.server_is_suspended(scope.server_id)
            and not deleted
        )
        if not allowed:
            self._retire(websocket, scope.server_id)
            await self._send(
                websocket,
                {"type": "server.settings.unavailable.v1", "server_id": str(scope.server_id)},
            )
        return allowed

    async def _admit(self, websocket: WebSocket, scope: _Scope) -> None:
        """Establish ready before buffered notices; task failure cannot leak authority.

        This owned-task boundary translates unexpected infrastructure failures as
        safe temporary errors. Cancellation is propagated, never converted to denial.
        """
        try:
            async with scope.lock:
                decision = await self._decision(scope)
                if not await self._allowed(websocket, scope, decision):
                    return
                assert decision is not None and decision.settings_version is not None
                scope.membership_id = decision.membership_id
                scope.revision = int(decision.settings_version)
                scope.ready = await self._send(
                    websocket,
                    {
                        "type": "server.settings.ready.v1",
                        "server_id": str(scope.server_id),
                        "settings_version": decision.settings_version,
                    },
                    scope,
                )
            await self._deliver(websocket, scope)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning("Settings admission failed: %s", type(exc).__name__)
            if self._current(websocket, scope) and not scope.ready:
                self._retire(websocket, scope.server_id)
                await self._error(websocket, "delivery_unavailable", scope.server_id)

    async def invalidate(self, server_id: UUID, revision: int) -> None:
        """Select local scopes and retain the highest hint before awaiting delivery.

        All selected deliveries finish before failure propagates to durable retry;
        successful sockets advance their revision and ignore that retry's duplicate.
        """
        selected = [
            (ws, scopes[server_id]) for ws, scopes in self.scopes.items() if server_id in scopes
        ]
        for _, scope in selected:
            scope.pending = max(scope.pending, revision)
        results = await asyncio.gather(
            *(self._deliver(ws, scope) for ws, scope in selected), return_exceptions=True
        )
        for result in results:
            if isinstance(result, BaseException):
                raise result

    async def _deliver(self, websocket: WebSocket, scope: _Scope) -> None:
        """Reauthorize each new revision; failures retain pending work for broker retry."""
        async with scope.lock:
            if (
                not self._current(websocket, scope)
                or not scope.ready
                or scope.pending <= scope.revision
            ):
                return
            try:
                decision = await self._decision(scope)
            except ChannelAccessUnavailable:
                if self._current(websocket, scope):
                    await self._error(websocket, "delivery_unavailable", scope.server_id)
                raise
            if not await self._allowed(websocket, scope, decision):
                return
            assert decision is not None and decision.settings_version is not None
            revision = max(scope.pending, int(decision.settings_version))
            if await self._send(
                websocket,
                {
                    "type": "server.settings.invalidated.v1",
                    "server_id": str(scope.server_id),
                    "settings_version": str(revision),
                },
                scope,
            ):
                scope.revision = revision

    async def revoke_server(self, server_id: UUID) -> set[WebSocket]:
        """Retire only this server's metadata scopes before lifecycle cleanup awaits."""
        sockets = self.sockets_for_server(server_id)
        for websocket in sockets:
            self._retire(websocket, server_id)
        for websocket in sockets:
            await self._send(
                websocket, {"type": "server.settings.unavailable.v1", "server_id": str(server_id)}
            )
        return sockets

    async def queue_reset(self) -> None:
        """Withdraw baselines synchronously before closing sockets after consumer loss."""
        self.bound = False
        sockets = list(self.scopes)
        for websocket in sockets:
            self.disconnect(websocket)
        await asyncio.gather(*(self._close_socket(ws) for ws in sockets))

    async def close(self) -> None:
        """Cancel and await every admission before shared HTTP resources are closed."""
        await self.queue_reset()
        tasks = list(self._tasks)
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
