"""Relay owner-built live events to the session sockets allowed to receive them.

A signed-in client opens one session socket on the existing Gateway ``/ws`` and
sends ``gateway.identify.v1``. From then on this coordinator pushes
``gateway.dispatch.v1`` frames whose ``data`` was built by the owning service, so
the client can patch its state without an HTTP read. Communications decides only
*which local sockets* an event reaches; it never reads or reshapes the data.

There is no resume and no replay buffer. Every way a frame can be missed ends in
the same repair on the client: a closed socket (reconnect, ready, re-read what is
mounted) or a ``gateway.resync.v1`` frame (re-read that scope). The rules here
exist to guarantee one of those two always happens. The wire contract is
``discordia-infra/docs/contracts/realtime-gateway-v1.md``.
"""

import asyncio
import logging
from contextlib import suppress
from dataclasses import dataclass, field
from typing import TYPE_CHECKING
from uuid import UUID

from fastapi import WebSocket, WebSocketDisconnect
from pydantic import ValidationError

from app.integrations.live_audience import HttpLiveAudience, LiveAudienceUnavailable
from app.modules.realtime.gateway_schemas import (
    ChannelViewersAudience,
    EveryoneAudience,
    LiveDispatchEnvelope,
    LiveDispatchPayload,
    MembershipChangedEnvelope,
    ServerMembersAudience,
    ServerPermissionAudience,
    StaffAudience,
    UsersAudience,
)

if TYPE_CHECKING:
    from app.modules.realtime.manager import ConnectionManager

logger = logging.getLogger(__name__)

HEARTBEAT_SECONDS = 30
MAX_EVENT_BYTES = 64 * 1024
MUTE_EVENT = "server.member.mute_updated"
_WRITE_SECONDS = 4
_RESYNC_ALL: dict[str, object] = {"type": "gateway.resync.v1", "all": True}


@dataclass
class _Session:
    """One identified socket: its trusted identity and the servers it may hear.

    ``ready`` is false until ``gateway.ready.v1`` has been written. An event that
    arrives before that cannot be delivered in order, so it sets ``dirty`` and the
    socket is told to resync right after ready instead of losing the change.
    """

    user_id: UUID
    session_id: UUID
    staff: bool
    scopes: dict[UUID, UUID] = field(default_factory=dict)
    ready: bool = False
    dirty: bool = False


class GatewaySessions:
    """Own identified session sockets for one process.

    State is process-local: another Communications process receives its own copy
    of every event on its own queue and serves its own sockets. ``bound`` mirrors
    whether this process currently holds that queue; while it does not, new
    sockets are refused, and when it is lost every socket is closed because the
    events missed in between cannot be replayed.
    """

    def __init__(self, manager: "ConnectionManager", audience: HttpLiveAudience) -> None:
        self.manager = manager
        self.audience = audience
        self.sessions: dict[WebSocket, _Session] = {}
        self.bound = False

    def disconnect(self, websocket: WebSocket) -> None:
        """Forget a socket synchronously so no later event can select it."""
        self.sessions.pop(websocket, None)

    async def _close(self, websocket: WebSocket, code: int) -> None:
        """Retire the session first, then close and release shared socket resources."""
        self.disconnect(websocket)
        self.manager.forget_identity(websocket)
        with suppress(TimeoutError, WebSocketDisconnect, RuntimeError, OSError):
            async with asyncio.timeout(_WRITE_SECONDS):
                await websocket.close(code=code)
        await self.manager.disconnect(websocket)

    async def _send(self, websocket: WebSocket, frame: dict[str, object]) -> bool:
        """Write one frame under the shared socket lock with a bounded deadline.

        The lock is the same one chat and unread writes use, so frames never
        interleave. A slow or failed write closes the socket: a client that did
        not receive a frame must reconnect and re-read rather than continue on
        state that silently skipped a change.
        """
        try:
            async with asyncio.timeout(_WRITE_SECONDS), self.manager.write_lock_for(websocket):
                if self.manager.identity_for(websocket) is None:
                    return False
                await websocket.send_json(frame)
            return True
        except (TimeoutError, WebSocketDisconnect, RuntimeError, OSError):
            await self._close(websocket, 1011)
            return False

    async def _error(self, websocket: WebSocket, code: str) -> None:
        await self._send(
            websocket, {"type": "error", "code": code, "message": "Live updates unavailable"}
        )

    async def command(self, websocket: WebSocket, data: dict[str, object]) -> None:
        """Handle the two client frames; neither accepts identity or scope claims."""
        kind = data.get("type")
        if kind == "gateway.heartbeat.v1" and len(data) == 1:
            await self._send(websocket, {"type": "gateway.heartbeat_ack.v1"})
        elif kind == "gateway.identify.v1" and len(data) == 1:
            await self._identify(websocket)
        else:
            await self._error(websocket, "validation_error")

    async def _identify(self, websocket: WebSocket) -> None:
        """Register the socket, load its scopes from Servers, then announce ready.

        The session is registered *before* the Servers call so an event arriving
        during that call marks it dirty instead of being missed. The user comes
        only from Gateway's handshake headers. Staff is read from the same
        handshake; a later loss of staff revokes the session and closes the
        socket through the existing session-revocation path.
        """
        identity = self.manager.identity_for(websocket)
        if identity is None:
            return
        if websocket in self.sessions:
            await self._error(websocket, "validation_error")
            return
        if not self.bound:
            await self._error(websocket, "delivery_unavailable")
            await self._close(websocket, 1013)
            return
        staff = websocket.headers.get("x-discordia-is-staff", "").lower() == "true"
        session = _Session(identity[0], identity[1], staff)
        self.sessions[websocket] = session
        try:
            scopes = await self.audience.scopes(session.user_id)
        except LiveAudienceUnavailable:
            if self.sessions.get(websocket) is session:
                await self._error(websocket, "delivery_unavailable")
                await self._close(websocket, 1013)
            return
        if self.sessions.get(websocket) is not session:
            return
        session.scopes = {scope.server_id: scope.membership_id for scope in scopes}
        ready: dict[str, object] = {
            "type": "gateway.ready.v1",
            "servers": [
                {
                    "server_id": str(scope.server_id),
                    "membership_id": str(scope.membership_id),
                    "live_seq": scope.live_seq,
                }
                for scope in scopes
            ],
            "staff": staff,
            "heartbeat_seconds": HEARTBEAT_SECONDS,
        }
        if not await self._send(websocket, ready):
            return
        session.ready = True
        if session.dirty:
            session.dirty = False
            await self._send(websocket, _RESYNC_ALL)

    def _ready(self) -> list[tuple[WebSocket, _Session]]:
        """Select deliverable sockets and mark every still-identifying one dirty."""
        ready = []
        for websocket, session in self.sessions.items():
            if session.ready:
                ready.append((websocket, session))
            else:
                session.dirty = True
        return ready

    async def _broadcast(self, sockets: list[WebSocket], frame: dict[str, object]) -> None:
        await asyncio.gather(*(self._send(websocket, frame) for websocket in sockets))

    async def resync_all(self) -> None:
        """Tell every local socket to re-read; used when an event cannot be trusted."""
        await self._broadcast([ws for ws, _ in self._ready()], _RESYNC_ALL)

    async def deliver(self, body: bytes) -> None:
        """Relay one owner event, or replace it with a resync when it is unusable.

        An oversized, malformed or unknown-audience event still means *something
        changed*, but this process cannot tell for whom, so every local socket is
        asked to re-read. Dropping it silently would leave clients stale forever.
        """
        if len(body) > MAX_EVENT_BYTES:
            await self.resync_all()
            return
        try:
            payload = LiveDispatchEnvelope.model_validate_json(body).payload
        except (ValidationError, ValueError):
            logger.warning("Unusable live event replaced by a resync")
            await self.resync_all()
            return
        targets = await self._targets(payload)
        await self._broadcast(targets, _frame(payload))
        await self._revalidate_voice(payload)

    async def _revalidate_voice(self, payload: LiveDispatchPayload) -> None:
        """Recheck a member's voice authority when their mute starts or ends.

        This is the one event whose meaning Communications acts on itself, because
        it enforces voice admission. A mute that ends by the clock produces no
        ``servers.permissions_changed.v1``; Servers announces it only through this
        scheduled live event. Without the recheck here, a listener whose mute
        expired would stay unable to speak until they rejoined. The event is only
        a cue: voice asks Servers for the current decision, so a forged or stale
        one cannot change anyone's access.
        """
        voice = self.manager.voice
        if payload.event != MUTE_EVENT or payload.server_id is None or voice is None:
            return
        try:
            user_id = UUID(str((payload.data or {}).get("user_id")))
        except ValueError:
            return
        try:
            await voice.revalidate_user(user_id, payload.server_id)
        except Exception as error:
            # The relay must keep delivering; the next join or signal rechecks anyway.
            logger.warning("Voice revalidation after a mute event failed: %s", type(error).__name__)

    async def _targets(self, payload: LiveDispatchPayload) -> list[WebSocket]:
        """Resolve the owner's audience to local sockets at delivery time."""
        ready = self._ready()
        audience = payload.audience
        if isinstance(audience, EveryoneAudience):
            return [ws for ws, _ in ready]
        if isinstance(audience, StaffAudience):
            return [ws for ws, session in ready if session.staff]
        if isinstance(audience, UsersAudience):
            users = set(audience.user_ids)
            return [ws for ws, session in ready if session.user_id in users]
        server_id = payload.server_id
        if server_id is None:
            # A server audience without a server cannot be attributed to anyone.
            await self._broadcast([ws for ws, _ in ready], _RESYNC_ALL)
            return []
        members = [(ws, session) for ws, session in ready if server_id in session.scopes]
        if isinstance(audience, ServerMembersAudience) or not members:
            return [ws for ws, _ in members]
        return await self._restricted(members, server_id, audience)

    async def _restricted(
        self,
        members: list[tuple[WebSocket, _Session]],
        server_id: UUID,
        audience: ServerPermissionAudience | ChannelViewersAudience,
    ) -> list[WebSocket]:
        """Ask Servers which connected members may see a restricted payload.

        Authorization is checked now, not when the event was published, so a
        member demoted in between is denied. If Servers cannot answer, nobody
        receives the payload; the local members are told to resync that server
        instead, which leaks nothing because their HTTP read is authorized by
        Servers again.
        """
        users = {session.user_id for _, session in members}
        try:
            if isinstance(audience, ServerPermissionAudience):
                allowed = await self.audience.allowed(
                    server_id, users, permission=audience.permission
                )
            else:
                allowed = await self.audience.allowed(
                    server_id, users, channel_id=audience.channel_id
                )
        except LiveAudienceUnavailable:
            await self._broadcast(
                [ws for ws, _ in members],
                {"type": "gateway.resync.v1", "server_id": str(server_id)},
            )
            return []
        return [ws for ws, session in members if session.user_id in allowed]

    def membership_changed(self, body: bytes) -> None:
        """Add or retire a server scope from the Servers membership event.

        Scopes loaded at identify would otherwise go stale: a user who joins a
        server later must start receiving its events, and one who leaves must
        stop. A socket still identifying is marked dirty because its snapshot
        from Servers may predate this change. Malformed events are ignored here;
        the durable revocation consumer owns enforcement for the same event.
        """
        try:
            change = MembershipChangedEnvelope.model_validate_json(body).payload
        except (ValidationError, ValueError):
            return
        for session in self.sessions.values():
            if session.user_id != change.user_id:
                continue
            if not session.ready:
                session.dirty = True
            elif change.present:
                session.scopes[change.server_id] = change.membership_id
            elif session.scopes.get(change.server_id) == change.membership_id:
                del session.scopes[change.server_id]

    async def queue_reset(self) -> None:
        """Close every session socket after this process lost its event queue.

        Events published while the queue was gone were never copied here and
        cannot be replayed. Close code 1012 makes each client reconnect and
        re-read, which is the only way to be sure it missed nothing.
        """
        self.bound = False
        await asyncio.gather(*(self._close(websocket, 1012) for websocket in list(self.sessions)))

    async def close(self) -> None:
        """Release every session socket at process shutdown."""
        await self.queue_reset()


def _frame(payload: LiveDispatchPayload) -> dict[str, object]:
    """Build the client frame; an owner ``data`` of ``None`` becomes a resync."""
    if payload.data is None:
        if payload.server_id is None:
            return _RESYNC_ALL
        return {"type": "gateway.resync.v1", "server_id": str(payload.server_id)}
    frame: dict[str, object] = {
        "type": "gateway.dispatch.v1",
        "event": payload.event,
        "data": payload.data,
    }
    if payload.server_id is not None:
        frame["server_id"] = str(payload.server_id)
    if payload.seq is not None:
        frame["seq"] = payload.seq
    return frame
