"""Deliver membership-authorized navigation invalidations over authenticated sockets.

Servers owns metadata and visibility. This process-local coordinator watches one
server per socket, including zero-role members, and forwards only revision hints.
The existing per-instance broker consumer supplies role invalidations; reconnect
readiness starts a fresh HTTP baseline instead of replaying or caching permissions.
"""

import asyncio
from contextlib import suppress
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Literal
from uuid import UUID

from fastapi import WebSocket, WebSocketDisconnect
from pydantic import BaseModel, ConfigDict, ValidationError

from app.integrations.channel_access import ChannelAccessUnavailable, ChannelAccessVerifier

if TYPE_CHECKING:
    from app.modules.realtime.manager import ConnectionManager


class NavigationCommand(BaseModel):
    """Select a scope without supplying recipient identity or permission claims."""

    model_config = ConfigDict(extra="forbid")
    type: Literal["server.navigation.subscribe.v1", "server.navigation.unsubscribe.v1"]
    server_id: UUID


@dataclass
class _Watch:
    """Fence admission and delivery while retaining a bounded pending revision."""

    server_id: UUID
    user_id: UUID
    session_id: UUID
    membership_id: UUID | None = None
    ready: bool = False
    revision: int = 0
    pending: int = 0
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)


class NavigationWatches:
    """Own one bounded watch per socket, independently of unread visibility.

    Registering before the admission await lets broker changes queue behind ready.
    Identity and membership incarnation are rechecked after external awaits. No
    metadata or grant result is cached, and a write deadline closes a stalled
    socket so reconnect can read a fresh authoritative baseline.
    """

    def __init__(self, manager: "ConnectionManager", verifier: ChannelAccessVerifier) -> None:
        self.manager = manager
        self.verifier = verifier
        self.watches: dict[WebSocket, _Watch] = {}
        self._delivery_slots = asyncio.Semaphore(8)

    def disconnect(self, websocket: WebSocket) -> None:
        """Retire even an admission waiting for its external membership decision."""
        self.watches.pop(websocket, None)

    def _retire(self, websocket: WebSocket, watch: _Watch) -> bool:
        """A late admission must never remove a replacement scope on the same socket."""
        if self.watches.get(websocket) is not watch:
            return False
        self.disconnect(websocket)
        return True

    def sockets_for_server(self, server_id: UUID) -> set[WebSocket]:
        """Expose only process-owned sockets for existing suspension/deletion cleanup."""
        return {ws for ws, watch in self.watches.items() if watch.server_id == server_id}

    def _current(self, websocket: WebSocket, watch: _Watch) -> bool:
        """Reject late results after logout, scope replacement, or local suspension."""
        return self.watches.get(websocket) is watch and self.manager.identity_for(websocket) == (
            watch.user_id,
            watch.session_id,
        )

    async def _send(self, websocket: WebSocket, value: dict[str, object]) -> bool:
        """Bound lock acquisition and writing; failed sockets cannot retain watches."""
        try:
            async with asyncio.timeout(4):
                await self.manager.send_json(websocket, value)
            return True
        except (TimeoutError, WebSocketDisconnect, RuntimeError, OSError):
            self.disconnect(websocket)
            with suppress(TimeoutError, WebSocketDisconnect, RuntimeError, OSError):
                async with asyncio.timeout(4):
                    await websocket.close(code=1011)
            return False

    async def _error(self, websocket: WebSocket, code: str) -> None:
        """Send stable feedback without exposing provider details or membership data."""
        await self._send(
            websocket, {"type": "error", "code": code, "message": "Navigation unavailable"}
        )

    async def command(self, websocket: WebSocket, data: dict[str, object]) -> None:
        """Validate the watch command before external authorization or state changes."""
        try:
            command = NavigationCommand.model_validate(data)
        except ValidationError:
            await self._error(websocket, "validation_error")
            return
        if command.type == "server.navigation.unsubscribe.v1":
            watch = self.watches.get(websocket)
            if watch is not None and watch.server_id == command.server_id:
                self.disconnect(websocket)
            await self._send(
                websocket,
                {"type": "server.navigation.unsubscribed.v1", "server_id": str(command.server_id)},
            )
            return
        await self._subscribe(websocket, command.server_id)

    async def _subscribe(self, websocket: WebSocket, server_id: UUID) -> None:
        """Register before authorization and send ready before queued changes.

        Replacing a socket's scope retires its old admission. Missing membership
        and provider failure both remove the pending watch, but only confirmed
        denial reports forbidden. A current member need not see any channel.
        """
        identity = self.manager.identity_for(websocket)
        if identity is None:
            return
        watch = _Watch(server_id, *identity)
        self.watches[websocket] = watch
        async with watch.lock:
            try:
                decision = await self.verifier.get_navigation_membership(watch.user_id, server_id)
            except ChannelAccessUnavailable:
                if self._retire(websocket, watch):
                    await self._error(websocket, "delivery_unavailable")
                return
            if not self._current(websocket, watch):
                self._retire(websocket, watch)
                return
            if (
                decision is None
                or self.manager.server_is_suspended(server_id)
                or await self.manager.server_is_deleted(server_id)
            ):
                if self._retire(websocket, watch):
                    await self._error(websocket, "forbidden")
                return
            if not self._current(websocket, watch):
                return
            watch.membership_id = decision.membership_id
            watch.revision = int(decision.access_version)
            watch.ready = await self._send(
                websocket,
                {
                    "type": "server.navigation.ready.v1",
                    "server_id": str(server_id),
                    "access_version": decision.access_version,
                },
            )

    async def invalidate(self, server_id: UUID, revision: int) -> None:
        """Select local watchers only; never enumerate server members or role assignees."""
        selected = [
            (ws, watch) for ws, watch in self.watches.items() if watch.server_id == server_id
        ]
        for _, watch in selected:
            watch.pending = max(watch.pending, revision)
        await asyncio.gather(*(self._deliver(ws, watch) for ws, watch in selected))

    async def _deliver(self, websocket: WebSocket, watch: _Watch) -> None:
        """Coalesce revisions and recheck membership before a content-free notice.

        Provider failure propagates so the durable consumer retries. Confirmed
        denial or a new membership incarnation retires the old watch. Changes
        arriving during admission wait behind ready rather than being discarded.
        """
        async with self._delivery_slots, watch.lock:
            if (
                not self._current(websocket, watch)
                or not watch.ready
                or watch.pending <= watch.revision
            ):
                return
            decision = await self.verifier.get_navigation_membership(watch.user_id, watch.server_id)
            if not self._current(websocket, watch):
                return
            if decision is None or decision.membership_id != watch.membership_id:
                self.disconnect(websocket)
                await self._error(websocket, "forbidden")
                return
            revision = max(watch.pending, int(decision.access_version))
            if await self._send(
                websocket,
                {
                    "type": "server.navigation.invalidated.v1",
                    "server_id": str(watch.server_id),
                    "access_version": str(revision),
                },
            ):
                watch.revision = revision
