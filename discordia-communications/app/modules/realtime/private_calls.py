"""Deliver private-call control and directed negotiation to authenticated sockets.

Each process owns local endpoint IDs and personal broker listeners. MongoDB owns
call state: broker state messages are hints that trigger an authorized read. A
five-second pass renews selected local endpoints, expires abandoned calls and
repairs lost control hints. SDP/ICE is never persisted or replayed on reconnect.
"""

import asyncio
import logging
from contextlib import suppress
from dataclasses import dataclass, field
from uuid import UUID, uuid4

from fastapi import WebSocket, WebSocketDisconnect
from pydantic import ValidationError

from app.core.request_context import start_shared_task
from app.modules.calls.schemas import (
    CallChanged,
    CallCommand,
    CallEnvelope,
    CallRecord,
    CallSignal,
    CallStart,
    CallSync,
    RoutedCallSignal,
)
from app.modules.calls.service import CallActor, CallError, PrivateCalls
from app.modules.messages.direct_service import DirectError
from app.modules.realtime.adapter import FanoutAdapter, FanoutPublishError, FanoutSubscriptionError

logger = logging.getLogger(__name__)
MAINTENANCE_SECONDS = 5


@dataclass
class CallSocket:
    """Keep process-local ownership and the last observed call for gap recovery."""

    actor: CallActor
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    observed: UUID | None = None
    revision: int = -1
    terminal: bool = False
    closing: bool = False
    community_bound: bool = False


class PrivateCallSockets:
    """Share the authenticated socket writer while isolating calls from DM history.

    Every local session of a user hears ringing and final state. Only the caller
    socket and the first accepting recipient socket can negotiate media. The
    local lock orders command completion against teardown; database predicates
    provide the separate cross-process ordering guarantee.
    """

    def __init__(self, manager, service: PrivateCalls, adapter: FanoutAdapter) -> None:
        self.manager = manager
        self.service = service
        self.adapter = adapter
        self.sockets: dict[WebSocket, CallSocket] = {}
        self.users: dict[UUID, set[WebSocket]] = {}
        self.listeners: dict[UUID, asyncio.Task] = {}
        self.failed: set[UUID] = set()
        self.lock = asyncio.Lock()
        self.maintenance: asyncio.Task | None = None

    async def start(self) -> None:
        """Acquire the broker before readiness and own one bounded maintenance task."""
        await self.adapter.start()
        self.maintenance = asyncio.create_task(self._run())

    def bind_community(self, socket: WebSocket) -> None:
        """Give a mixed transport the existing community revocation lifecycle.

        The router marks it before awaiting any community admission. The marker
        stays until disconnect, so membership loss also fences in-flight work;
        an unsubscribe must not make an older admission look private-only again.
        """
        if entry := self.sockets.get(socket):
            entry.community_bound = True

    def private_only(self, socket: WebSocket) -> bool:
        """Preserve admitted personal endpoints during community-only eviction.

        Every socket can use calls, so registration alone is insufficient. Only
        endpoints that never dispatched a community command are exempt; Users
        session revocation and actual transport loss still close them normally.
        """
        entry = self.sockets.get(socket)
        return entry is not None and not entry.community_bound

    async def is_ready(self) -> bool:
        return (
            self.maintenance is not None
            and not self.maintenance.done()
            and await self.adapter.is_ready()
        )

    async def _write(self, socket: WebSocket, value: dict) -> None:
        """Bound slow recipients while sharing the writer with other socket protocols."""
        async with asyncio.timeout(2):
            await self.manager.send_json(socket, value)

    async def connect(self, socket: WebSocket) -> None:
        """Bind the personal route before announcing readiness or reading current state."""
        identity = self.manager.identity_for(socket)
        if identity is None:
            return
        async with self.lock:
            user = identity[0]
            if user not in self.listeners:
                await self.adapter.prepare_subscription(user)
                entered = asyncio.Event()
                self.listeners[user] = start_shared_task(self._listen(user, entered))
                await entered.wait()
            if (
                self.manager.identity_for(socket) != identity
                or user in self.failed
                or self.listeners[user].done()
            ):
                if not self.users.get(user):
                    await self._release(user)
                raise FanoutSubscriptionError("private calls unavailable")
            actor = CallActor(
                user,
                uuid4(),
                lambda: (
                    self.manager.identity_for(socket) == identity
                    and socket in self.sockets
                    and not self.sockets[socket].closing
                ),
            )
            self.sockets[socket] = CallSocket(actor)
            self.users.setdefault(user, set()).add(socket)
        await self._write(socket, {"type": "call.ready.v1", "endpoint_id": str(actor.endpoint)})
        record = await self.service.current(user)
        if record is not None:
            await self._state(socket, record)

    async def _listen(self, user: UUID, entered: asyncio.Event) -> None:
        """Treat loss of a personal listener as lost admission, not silent deafness."""
        entered.set()
        try:
            async for raw in self.adapter.subscribe(user):
                try:
                    envelope = CallEnvelope.validate_json(raw)
                except ValidationError:
                    continue
                try:
                    await self._receive(user, envelope)
                except (CallError, DirectError) as error:
                    if error.code == "not_found":
                        continue
                    raise
            raise FanoutSubscriptionError("private-call listener ended")
        except asyncio.CancelledError:
            raise
        except Exception:
            # Callback boundary: never log broker bodies, SDP/ICE or provider details.
            self.failed.add(user)
            logger.warning("Private-call listener unavailable")
            for socket in tuple(self.users.get(user, ())):
                await self._retire(socket)

    async def _receive(self, user: UUID, envelope) -> None:
        """Recheck durable ownership and current endpoint identity before any delivery."""
        record = await self.service.current(user, envelope.call_id)
        for socket in tuple(self.users.get(user, ())):
            if isinstance(envelope, CallChanged):
                await self._state(socket, record)
            else:
                await self._signal_received(socket, record, envelope)

    async def _state(self, socket: WebSocket, record: CallRecord) -> None:
        entry = self.sockets.get(socket)
        if entry is None or not entry.actor.is_current():
            return
        if entry.observed == record.id and entry.revision >= record.revision:
            return
        try:
            await self._write(socket, {"type": "call.state.v1", "call": record.public()})
        except (WebSocketDisconnect, RuntimeError, TimeoutError):
            await self._retire(socket)
            return
        entry.observed, entry.revision = record.id, record.revision
        entry.terminal = record.state == "ended"

    async def _signal_received(
        self, socket: WebSocket, record: CallRecord, signal: RoutedCallSignal
    ) -> None:
        """Reject delayed negotiation after termination or from an unselected tab."""
        entry = self.sockets.get(socket)
        if entry is None or not entry.actor.is_current() or record.state != "active":
            return
        endpoints = {record.caller_endpoint, record.callee_endpoint}
        if (
            record.revision != signal.revision
            or signal.source_endpoint not in endpoints
            or signal.target_endpoint not in endpoints
            or signal.source_endpoint == signal.target_endpoint
            or entry.actor.endpoint != signal.target_endpoint
            or not record.owns(entry.actor.user, entry.actor.endpoint)
        ):
            return
        await self._write(socket, signal.model_dump(mode="json"))

    async def _publish(self, record: CallRecord) -> None:
        """Attempt both recipients even if the first publication fails after commit."""
        hint = CallChanged(call_id=record.id).model_dump_json()
        results = await asyncio.gather(
            *(self.adapter.publish(user, hint) for user in record.participants),
            return_exceptions=True,
        )
        for result in results:
            if isinstance(result, Exception):
                raise result

    async def handle(self, socket: WebSocket, data: dict) -> None:
        """Validate commands and serialize each endpoint's command/teardown lifecycle."""
        entry = self.sockets.get(socket)
        if entry is None or not entry.actor.is_current():
            return
        request = None
        try:
            command = CallCommand.validate_python(data)
            request = command.request_id
            async with entry.lock:
                entry.actor.check()
                await self._execute(socket, entry, command)
        except ValidationError:
            await self._error(socket, "invalid_request", request)
        except (CallError, DirectError) as error:
            await self._error(socket, error.code, request)
        except FanoutPublishError:
            await self._error(socket, "delivery_unavailable", request)
        finally:
            if not entry.actor.is_current():
                await self._abandon(entry)

    async def _execute(self, socket: WebSocket, entry: CallSocket, command) -> None:
        """Acknowledge durable control before independent transient distribution.

        Publication is still attempted after an ACK write fails. Logout racing the
        database write instead triggers teardown and never restores socket admission.
        """
        if isinstance(command, CallSignal):
            await self._send_signal(socket, entry.actor, command)
            return
        if isinstance(command, CallStart):
            record = await self.service.start(entry.actor, command)
        elif isinstance(command, CallSync):
            record = await self.service.current(entry.actor.user, command.call_id)
        else:
            record = await self.service.act(entry.actor, command)
        entry.actor.check()
        # A failed ACK must not suppress publication of an already committed result.
        try:
            await self._write(
                socket,
                {
                    "type": "call.ack.v1",
                    "request_id": str(command.request_id),
                    "call": record.public() if record else None,
                },
            )
        finally:
            if record is not None and not isinstance(command, CallSync):
                await self._publish(record)

    async def _send_signal(self, socket: WebSocket, actor: CallActor, command: CallSignal) -> None:
        """Route transient negotiation only to the other admitted endpoint.

        A failed publish ends this call rather than leaving peers negotiating an
        uncertain channel. State reconciliation repairs the end notice, never SDP.
        """
        record = await self.service.signal(actor, command.call_id)
        target_user = record.callee_id if actor.user == record.caller_id else record.caller_id
        target = (
            record.callee_endpoint
            if actor.endpoint == record.caller_endpoint
            else (record.caller_endpoint)
        )
        envelope = RoutedCallSignal(
            call_id=record.id,
            source_endpoint=actor.endpoint,
            target_endpoint=target,
            revision=record.revision,
            signal=command.signal,
        )
        try:
            await self.adapter.publish(target_user, envelope.model_dump_json())
        except FanoutPublishError:
            await self.service.disconnect(actor, "transport_unavailable")
            raise
        if actor.is_current():
            await self._write(
                socket,
                {
                    "type": "call.signal_ack.v1",
                    "request_id": str(command.request_id),
                    "call_id": str(record.id),
                },
            )

    async def _error(self, socket: WebSocket, code: str, request: UUID | None) -> None:
        entry = self.sockets.get(socket)
        if entry is not None and entry.actor.is_current():
            value = {"type": "call.error.v1", "code": code}
            if request is not None:
                value["request_id"] = str(request)
            await self._write(socket, value)

    async def _abandon(self, entry: CallSocket) -> None:
        """Clean a write that completed during logout without reviving socket delivery."""
        record = await self.service.disconnect(entry.actor)
        if record is not None:
            with suppress(FanoutPublishError):
                await self._publish(record)

    async def disconnect(self, socket: WebSocket) -> None:
        """Fence immediately, then finish the selected call before releasing its route.

        Failed database cleanup retains the closing entry for revocation redelivery;
        no further heartbeat or command may renew it while cleanup is pending.
        """
        entry = self.sockets.get(socket)
        if entry is None:
            return
        entry.closing = True
        async with entry.lock:
            await self._abandon(entry)
        async with self.lock:
            user = entry.actor.user
            if self.users[user] == {socket}:
                await self._release(user)
            self.sockets.pop(socket, None)
            self.users[user].discard(socket)
            if not self.users[user]:
                del self.users[user]

    async def _release(self, user: UUID) -> None:
        task = self.listeners.get(user)
        if task is not None and task is not asyncio.current_task():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        await self.adapter.release_subscription(user)
        self.listeners.pop(user, None)
        self.failed.discard(user)

    async def tick(self) -> None:
        """Renew local selected sockets and reconcile authoritative state after hint loss."""
        if not await self.adapter.is_ready():
            raise FanoutSubscriptionError("private calls unavailable")
        await self._renew_selected()
        for record in await self.service.expire_due():
            await self._publish(record)
        for user in tuple(self.users):
            active = await self.service.current(user)
            for socket in tuple(self.users.get(user, ())):
                entry = self.sockets.get(socket)
                if entry is None:
                    continue
                if (
                    entry.observed is not None
                    and not entry.terminal
                    and (active is None or active.id != entry.observed)
                ):
                    previous = await self.service.current(user, entry.observed)
                    await self._state(socket, previous)
                if active is not None:
                    await self._state(socket, active)

    async def _renew_selected(self) -> None:
        """Require bounded broker confirmation before renewing selected call leases.

        An apparently connected AMQP connection can remain silent during an outage.
        Republishing one content-free state hint per locally owned call tests the
        actual publication path; failure withdraws admission instead of renewing a
        call whose peers can no longer exchange negotiation or end controls.
        """
        confirmed = set()
        for entry in tuple(self.sockets.values()):
            if entry.actor.is_current():
                try:
                    active = await self.service.current(entry.actor.user)
                    if (
                        active is not None
                        and active.id not in confirmed
                        and (
                            active.state == "ended"
                            or active.owns(entry.actor.user, entry.actor.endpoint)
                        )
                    ):
                        await self._publish(active)
                        confirmed.add(active.id)
                    await self.service.renew(entry.actor)
                except CallError as error:
                    if error.code != "not_found":
                        raise

    async def _retire(self, socket: WebSocket) -> None:
        entry = self.sockets.get(socket)
        if entry is not None:
            entry.closing = True
            with suppress(CallError, DirectError, FanoutPublishError):
                async with entry.lock:
                    await self._abandon(entry)
        with suppress(WebSocketDisconnect, RuntimeError, TimeoutError):
            async with asyncio.timeout(2):
                await socket.close(code=1013)

    async def _run(self) -> None:
        """Keep deadline work alive through dependency failure without renewing admission."""
        while True:
            await asyncio.sleep(MAINTENANCE_SECONDS)
            try:
                await self.tick()
            except (CallError, DirectError, FanoutPublishError, FanoutSubscriptionError):
                logger.warning("Private-call maintenance unavailable")
                for socket in tuple(self.sockets):
                    await self._retire(socket)

    async def close(self) -> None:
        """Stop callbacks before the database closes, even if cleanup is unavailable.

        Successful cleanup ends selected calls immediately. If storage is down,
        independent persisted leases let another healthy process expire them later;
        retaining live tasks against a closed database cannot improve that outcome.
        """
        if self.maintenance is not None:
            self.maintenance.cancel()
            await asyncio.gather(self.maintenance, return_exceptions=True)
        for socket in tuple(self.sockets):
            try:
                await self.disconnect(socket)
            except (CallError, DirectError, FanoutSubscriptionError):
                logger.warning("Private-call shutdown cleanup unavailable; leases will expire")
        tasks = tuple(self.listeners.values())
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        await self.adapter.close()
        self.sockets.clear()
        self.users.clear()
        self.listeners.clear()
