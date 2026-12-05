"""Coordinate authorized voice participants without storing or transporting media.

Each process owns its local sockets. Full presence snapshots travel through the
existing transient fan-out, on voice-only routing keys. Peers discover one another
on admission and periodic refresh; remote presence expires after a bounded lease.
This is eventual room discovery, not a transactional distributed membership store.
A broker failure removes local voice admission and requires a fresh client join.
"""

from __future__ import annotations

import asyncio
import logging
from contextlib import suppress
from dataclasses import dataclass, field
from time import monotonic
from typing import TYPE_CHECKING
from uuid import UUID, uuid4

from fastapi import WebSocket, WebSocketDisconnect
from pydantic import ValidationError
from pymongo.errors import PyMongoError

from app.core.request_context import start_shared_task
from app.integrations.channel_access import ChannelAccessUnavailable, ChannelAccessVerifier
from app.modules.messages.exceptions import ServerStreamFencedError
from app.modules.realtime.adapter import FanoutAdapter, FanoutPublishError
from app.modules.realtime.voice_schemas import (
    Participant,
    Presence,
    RoutedSignal,
    VoiceEnvelope,
    VoiceJoin,
    VoiceLeave,
    VoiceSetMicrophone,
    VoiceSignal,
    VoiceUnwatch,
    VoiceWatch,
)

if TYPE_CHECKING:
    from app.modules.realtime.manager import ConnectionManager

logger = logging.getLogger(__name__)
HEARTBEAT_SECONDS = 5.0
PRESENCE_TTL_SECONDS = 15.0
SOCKET_WRITE_SECONDS = 2.0
SIGNAL_GRANT_SECONDS = 30.0
MAX_WATCHED_CHANNELS = 50


class VoiceError(Exception):
    """A stable public error; never includes SDP, ICE, credentials or provider data."""

    def __init__(self, code: str) -> None:
        self.code = code
        super().__init__(code)


@dataclass
class LocalParticipant:
    """Bind one admitted participant to a local socket and its authorized room."""

    websocket: WebSocket
    public: Participant
    server_id: UUID
    channel_id: UUID
    supports_listen_only: bool = False
    signal_grant_until: float = 0.0  # Monotonic end of the last full Servers grant.


@dataclass
class RemotePresence:
    """Use local monotonic receipt time; another process's clock is not trusted."""

    snapshot: Presence
    received_at: float


@dataclass
class Room:
    """Own one local subscription and temporary observations of remote processes.

    Sequence fences remain after expiry until the room is released, preventing a
    delayed older snapshot from bringing a departed participant back to life.
    """

    server_id: UUID
    local: dict[WebSocket, LocalParticipant] = field(default_factory=dict)
    observers: set[WebSocket] = field(default_factory=set)
    remote: dict[UUID, RemotePresence] = field(default_factory=dict)
    sequences: dict[UUID, int] = field(default_factory=dict)
    listener: asyncio.Task | None = None


class VoiceRooms:
    """Serialize room transitions, permissions and broker callbacks in one process.

    A single lock makes a switch and its local cleanup inspectable. HTTP checks have
    the adapter's bounded timeout. Revocation removes connection identity before
    waiting for this lock, so an in-flight join cannot resurrect a revoked socket.
    Different devices are independent participants; no distributed account lock is
    introduced. Audio shutdown remains the client's responsibility.
    """

    def __init__(
        self,
        adapter: FanoutAdapter,
        verifier: ChannelAccessVerifier,
        connections: ConnectionManager,
    ) -> None:
        self.adapter = adapter
        self.verifier = verifier
        self.connections = connections
        self.instance_id = uuid4()
        self.rooms: dict[UUID, Room] = {}
        self.participants: dict[WebSocket, LocalParticipant] = {}
        self._lock = asyncio.Lock()
        self._sequence = 0
        self._pending_release: set[UUID] = set()
        self._heartbeat: asyncio.Task | None = None

    async def start(self) -> None:
        """Start the transient adapter before accepting rooms and renewing leases."""
        await self.adapter.start()
        self._heartbeat = asyncio.create_task(self._run_heartbeat())

    async def watch(self, websocket: WebSocket, command: VoiceWatch) -> None:
        """Bind authorized observation without creating or moving a participant.

        A socket watches at most fifty channels, independently of its joined room.
        Bind before discovery so remote replies cannot fall into a setup gap. The
        first roster confirms a watch, not globally complete presence; permission
        and socket identity are rechecked after external awaits before disclosure.
        """
        async with self._lock:
            identity = self.connections.identity_for(websocket)
            if (
                identity is None
                or self.connections.server_is_suspended(command.server_id)
                or await self.connections.server_is_deleted(command.server_id)
                or not await self.verifier.can_observe_voice(
                    identity[0], command.channel_id, command.server_id
                )
            ):
                raise VoiceError("voice_forbidden")
            if (
                self.connections.identity_for(websocket) != identity
                or self.connections.server_is_suspended(command.server_id)
                or await self.connections.server_is_deleted(command.server_id)
            ):
                raise VoiceError("voice_forbidden")
            watched = [key for key, room in self.rooms.items() if websocket in room.observers]
            if command.channel_id not in watched and len(watched) >= MAX_WATCHED_CHANNELS:
                raise VoiceError("voice_watch_limit")
            await self._prepare_room(command.channel_id, command.server_id)
            room = self.rooms[command.channel_id]
            if (
                self.connections.identity_for(websocket) != identity
                or self.connections.server_is_suspended(command.server_id)
                or await self.connections.server_is_deleted(command.server_id)
            ):
                if not room.local and not room.observers:
                    await self._release_room(command.channel_id)
                raise VoiceError("voice_forbidden")
            room.observers.add(websocket)
            try:
                await self._publish_presence(command.channel_id, request_snapshot=True)
                await self._send_observer(websocket, command.channel_id, command.request_id)
            except FanoutPublishError:
                await self._fail_room(command.channel_id)
                raise VoiceError("voice_unavailable") from None

    async def unwatch(self, websocket: WebSocket, command: VoiceUnwatch) -> None:
        """Retry stopping a watch safely without affecting voice or text admission."""
        async with self._lock:
            if self.connections.identity_for(websocket) is None:
                raise VoiceError("voice_forbidden")
            room = self.rooms.get(command.channel_id)
            if room and room.server_id != command.server_id:
                raise VoiceError("voice_forbidden")
            await self._drop_watch(
                websocket,
                command.channel_id,
                "unwatched",
                request_id=command.request_id,
                server_id=command.server_id,
            )

    async def _drop_watch(
        self,
        websocket: WebSocket,
        channel_id: UUID,
        reason: str,
        *,
        request_id: UUID | None = None,
        server_id: UUID | None = None,
    ) -> None:
        """Forget observation before I/O, and release only a recipient-free room.

        A withdrawal asks clients to discard the channel roster; an empty authorized
        room is a different event. Cleanup never removes another watch or a joined
        participant. Failed broker teardown uses the existing retry fence.
        """
        room = self.rooms.get(channel_id)
        if room:
            room.observers.discard(websocket)
            server_id = room.server_id
        event = {
            "type": "voice_unwatched",
            "server_id": str(server_id),
            "channel_id": str(channel_id),
            "reason": reason,
        }
        if request_id is not None:
            event["request_id"] = str(request_id)
        with suppress(WebSocketDisconnect, RuntimeError):
            await self._send(websocket, event)
        if room and not room.local and not room.observers:
            await self._release_room(channel_id)

    async def _send_observer(
        self,
        websocket: WebSocket,
        channel_id: UUID,
        request_id: UUID | None = None,
    ) -> None:
        """Disclose a roster only after current visibility and identity checks.

        Servers failure and role loss both withdraw the watch, not the login session.
        Full replacements tolerate duplicate announcements and represent the final
        departure with an empty list. Observers receive no session IDs or signals.
        """
        room = self.rooms.get(channel_id)
        if room is None or websocket not in room.observers:
            return
        identity = self.connections.identity_for(websocket)
        allowed = bool(
            identity
            and not self.connections.server_is_suspended(room.server_id)
            and not await self.connections.server_is_deleted(room.server_id)
            and await self.verifier.can_observe_voice(identity[0], channel_id, room.server_id)
            and self.connections.identity_for(websocket) == identity
            and not self.connections.server_is_suspended(room.server_id)
            and not await self.connections.server_is_deleted(room.server_id)
        )
        if not allowed:
            await self._drop_watch(websocket, channel_id, "access_revoked")
            return
        event = {
            "type": "voice_presence",
            "server_id": str(room.server_id),
            "channel_id": str(channel_id),
            "participants": [
                p.model_dump(mode="json")
                for p in sorted(self._roster(channel_id).values(), key=lambda p: p.participant_id)
            ],
        }
        if request_id is not None:
            event["request_id"] = str(request_id)
        try:
            await self._send(websocket, event)
        except (WebSocketDisconnect, RuntimeError):
            await self._drop_watch(websocket, channel_id, "disconnected")

    async def _join_is_current(
        self, websocket: WebSocket, identity: tuple[UUID, UUID], server_id: UUID
    ) -> bool:
        """Close the broker-prepare race against suspension or terminal deletion."""
        return (
            self.connections.identity_for(websocket) == identity
            and not self.connections.server_is_suspended(server_id)
            and not await self.connections.server_is_deleted(server_id)
        )

    async def join(self, websocket: WebSocket, command: VoiceJoin) -> None:
        """Authorize destination before releasing the old room; reject stale identity.

        An unauthorized switch preserves the old room. Once that check succeeds,
        broker failure can leave the caller outside both rooms rather than pretending
        the new admission succeeded. Repeated joins to the current room reuse its ID.
        """
        identity = await self._authorize_join(websocket, command)

        async with self._lock:
            if (
                self.connections.identity_for(websocket) != identity
                or self.connections.server_is_suspended(command.server_id)
                or await self.connections.server_is_deleted(command.server_id)
                or not await self._voice_access_allowed(
                    identity[0], command.channel_id, command.server_id
                )
                or self.connections.identity_for(websocket) != identity
                or self.connections.server_is_suspended(command.server_id)
                or await self.connections.server_is_deleted(command.server_id)
            ):
                raise VoiceError("voice_forbidden")
            try:
                await self.connections.record_server_activity(websocket, command.server_id)
            except ServerStreamFencedError as exc:
                raise VoiceError("voice_forbidden") from exc
            except (PyMongoError, TimeoutError) as exc:
                raise VoiceError("voice_unavailable") from exc
            if self.connections.identity_for(websocket) != identity:
                raise VoiceError("voice_forbidden")
            previous = self.participants.get(websocket)
            if previous and previous.channel_id == command.channel_id:
                await self._joined(previous, command.request_id)
                await self._send_roster(command.channel_id)
                return
            await self._prepare_room(command.channel_id, command.server_id)
            if not await self._join_is_current(websocket, identity, command.server_id):
                if (
                    not self.rooms[command.channel_id].local
                    and not self.rooms[command.channel_id].observers
                ):
                    await self._release_room(command.channel_id)
                raise VoiceError("voice_forbidden")
            if previous:
                await self._remove(previous, "switched")
            await self._enter_room(websocket, command, identity[0])

    async def _enter_room(self, websocket: WebSocket, command: VoiceJoin, user_id: UUID) -> None:
        """Commit transient participation with a server-controlled microphone capability.

        Admission is already checked under the room lock. Snapshot publication and
        ACK may fail after insertion; withdraw the room rather than retaining an
        unconfirmed participant. The ACK rechecks socket identity after broker I/O.
        """
        can_speak: bool | None = None  # Unknown on outage: never admits; released below.
        with suppress(ChannelAccessUnavailable):
            can_speak = await self.verifier.can_speak(
                user_id, command.channel_id, command.server_id
            )
        if can_speak is None or (not can_speak and not command.supports_listen_only):
            room = self.rooms[command.channel_id]
            if not room.local and not room.observers:
                await self._release_room(command.channel_id)
            raise VoiceError("voice_forbidden" if can_speak is False else "voice_unavailable")
        participant = LocalParticipant(
            websocket,
            Participant(
                participant_id=uuid4(),
                user_id=user_id,
                muted=command.muted or not can_speak,
                deafened=command.deafened,
                can_speak=can_speak,
            ),
            command.server_id,
            command.channel_id,
            command.supports_listen_only,
            signal_grant_until=monotonic() + SIGNAL_GRANT_SECONDS,
        )
        self.participants[websocket] = participant
        self.rooms[command.channel_id].local[websocket] = participant
        try:
            await self._publish_presence(command.channel_id, request_snapshot=True)
            await self._joined(participant, command.request_id)
            await self._send_roster(command.channel_id)
        except (FanoutPublishError, WebSocketDisconnect, RuntimeError):
            await self._fail_room(command.channel_id)
            raise VoiceError("voice_unavailable") from None

    async def _authorize_join(self, websocket: WebSocket, command: VoiceJoin) -> tuple[UUID, UUID]:
        """Obtain a current versioned grant outside the voice-room lock.

        The synchronous Servers decision can heal only an older suspension fence.
        Terminal deletion remains authoritative in memory and in MongoDB before and
        after the provider awaits.
        """
        identity = self.connections.identity_for(websocket)
        if identity is None or await self.connections.server_is_deleted(command.server_id):
            raise VoiceError("voice_forbidden")
        admission = await self.verifier.resolve_voice_admission(
            identity[0],
            command.channel_id,
            command.server_id,
        )
        if admission is None or admission.server_id not in (None, command.server_id):
            raise VoiceError("voice_forbidden")
        if admission.access_version is not None:
            await self.connections.observe_server_access_grant(
                command.server_id,
                admission.access_version,
            )
        if not command.supports_listen_only and not await self.verifier.can_speak(
            identity[0], command.channel_id, command.server_id
        ):
            raise VoiceError("voice_forbidden")
        if (
            self.connections.identity_for(websocket) != identity
            or self.connections.server_is_suspended(command.server_id)
            or await self.connections.server_is_deleted(command.server_id)
        ):
            raise VoiceError("voice_forbidden")
        return identity

    async def _prepare_room(self, channel_id: UUID, server_id: UUID) -> None:
        """Bind before announcing presence; voice and text use separate adapters.

        A prior failed release must succeed before reusing its channel. Keeping that
        retry fence avoids admitting a socket onto a stale broker subscription. The
        same channel cannot be interpreted as belonging to a different server.
        """
        if channel_id in self.rooms:
            if self.rooms[channel_id].server_id != server_id:
                raise VoiceError("voice_forbidden")
            return
        try:
            if channel_id in self._pending_release:
                await self.adapter.release_subscription(channel_id)
                self._pending_release.remove(channel_id)
            await self.adapter.prepare_subscription(channel_id)
        except Exception:
            raise VoiceError("voice_unavailable") from None
        room = Room(server_id)
        self.rooms[channel_id] = room
        room.listener = start_shared_task(self._listen(channel_id))
        # The in-memory adapter binds when its iterator starts; RabbitMQ bound above.
        await asyncio.sleep(0)

    async def _joined(self, participant: LocalParticipant, request_id: UUID) -> None:
        """Confirm local admission only if logout did not win a broker await.

        Presence publication can yield while another task fences the socket. Withdraw
        the participant before reporting failure instead of confirming a revoked join.
        This acknowledgement does not promise complete distributed discovery.
        """
        if self.connections.identity_for(
            participant.websocket
        ) is None or self.connections.server_is_suspended(participant.server_id):
            await self._remove(participant, self._access_loss_reason(participant))
            raise VoiceError("voice_forbidden")
        await self._send(
            participant.websocket,
            {
                "type": "voice_joined",
                "request_id": str(request_id),
                "server_id": str(participant.server_id),
                "channel_id": str(participant.channel_id),
                "participant": participant.public.model_dump(mode="json"),
            },
        )

    async def leave(self, websocket: WebSocket, command: VoiceLeave) -> None:
        """Make leave retryable without letting a delayed leave cancel a new join.

        An absent participant is already gone and receives a successful response.
        A different current participant is a new admission, so an old command must
        be rejected rather than disconnecting the replacement call.
        """
        async with self._lock:
            participant = self.participants.get(websocket)
            if participant and participant.public.participant_id != command.participant_id:
                raise VoiceError("voice_stale_participant")
            if participant:
                await self._remove(participant, "left", notify=False)
            await self._send(
                websocket,
                {
                    "type": "voice_left",
                    "request_id": str(command.request_id),
                    "participant_id": str(command.participant_id),
                    "reason": "left",
                },
            )

    async def disconnect(self, websocket: WebSocket, reason: str = "disconnected") -> None:
        """Remove both participation and watches; a lost departure expires remotely."""
        async with self._lock:
            for channel_id, room in list(self.rooms.items()):
                if websocket in room.observers:
                    await self._drop_watch(websocket, channel_id, reason)
            participant = self.participants.get(websocket)
            if participant:
                await self._remove(participant, reason)

    async def close_channel(self, channel_id: UUID) -> None:
        """Withdraw all local voice participants when Servers deletes the channel."""
        async with self._lock:
            room = self.rooms.get(channel_id)
            if room:
                for websocket in list(room.observers):
                    await self._drop_watch(websocket, channel_id, "channel_deleted")
                for participant in list(room.local.values()):
                    await self._remove(participant, "channel_deleted")

    def sockets_for_server(self, server_id: UUID) -> set[WebSocket]:
        """Snapshot sockets with active voice admission in one server."""
        sockets = {
            participant.websocket
            for participant in self.participants.values()
            if participant.server_id == server_id
        }
        for room in self.rooms.values():
            if room.server_id == server_id:
                sockets.update(room.observers)
        return sockets

    async def close_server(self, server_id: UUID, reason: str = "server_deleted") -> set[WebSocket]:
        """Withdraw local participants and observers from one inaccessible server.

        Suspension and deletion share room cleanup but retain different client
        reasons and socket lifecycles. The returned sockets let terminal deletion
        report one server-wide error without making suspension close unrelated
        resources through this method.
        """
        affected = self.sockets_for_server(server_id)
        async with self._lock:
            for channel_id, room in list(self.rooms.items()):
                if room.server_id == server_id:
                    for websocket in list(room.observers):
                        await self._drop_watch(websocket, channel_id, reason)
                    for participant in list(room.local.values()):
                        await self._remove(participant, reason)
        return affected

    async def _remove(
        self,
        participant: LocalParticipant,
        reason: str,
        *,
        notify: bool = True,
    ) -> None:
        """Forget admission before I/O; delivery failure cannot preserve permission.

        Failure to announce departure withdraws the remaining local room too: it
        cannot safely continue distributed negotiation with a broken transport.
        Remote instances eventually remove our last advertised participants by lease.
        """
        self.participants.pop(participant.websocket, None)
        room = self.rooms.get(participant.channel_id)
        if room is None:
            return
        room.local.pop(participant.websocket, None)
        if notify:
            with suppress(WebSocketDisconnect, RuntimeError):
                await self._send(
                    participant.websocket,
                    {
                        "type": "voice_left",
                        "participant_id": str(participant.public.participant_id),
                        "reason": reason,
                    },
                )
        try:
            await self._publish_presence(participant.channel_id)
        except FanoutPublishError:
            await self._fail_room(participant.channel_id)
            return
        if room.local or room.observers:
            await self._send_roster(participant.channel_id)
        else:
            await self._release_room(participant.channel_id)

    async def set_microphone(self, websocket: WebSocket, command: VoiceSetMicrophone) -> None:
        """Announce this socket's desired state without controlling its audio track.

        A participant ID is a stale-command fence, not a credential: the registered
        socket must own it and retain current channel access. Tabs remain independent.
        Muted/deafened are assigned together; retries never toggle either flag.
        Repeated commands republish the full sequenced snapshot so a lost announcement
        can be repaired without history.

        Publication precedes the acknowledgement, which confirms local acceptance,
        not peer receipt or physical silence. Recheck identity after broker I/O so
        concurrent logout cannot receive a successful reply. A failed ACK withdraws
        only the sender; broker failure retains the existing whole-room policy.
        """
        async with self._lock:
            participant = self.participants.get(websocket)
            if participant is None or participant.public.participant_id != command.participant_id:
                raise VoiceError("voice_stale_participant")
            if not await self._authorized(participant):
                await self._remove(participant, "access_revoked")
                raise VoiceError("voice_forbidden")
            if not command.muted and not participant.public.can_speak:
                await self._send_roster(participant.channel_id)
                raise VoiceError("invalid_voice_command")
            participant.public = participant.public.model_copy(
                update={"muted": command.muted, "deafened": command.deafened}
            )
            try:
                await self._publish_presence(participant.channel_id)
            except FanoutPublishError:
                await self._fail_room(participant.channel_id)
                raise VoiceError("voice_unavailable") from None
            if self.connections.identity_for(websocket) is None:
                await self._remove(participant, self._access_loss_reason(participant))
                raise VoiceError("voice_forbidden")
            try:
                await self._send(
                    websocket,
                    {
                        "type": "voice_microphone_set",
                        "request_id": str(command.request_id),
                        "channel_id": str(participant.channel_id),
                        "participant": participant.public.model_dump(mode="json"),
                    },
                )
            except (WebSocketDisconnect, RuntimeError):
                await self._remove(participant, "disconnected", notify=False)
                raise WebSocketDisconnect(code=1006) from None
            await self._send_roster(participant.channel_id)

    async def signal(self, websocket: WebSocket, command: VoiceSignal) -> None:
        """Check sender access and room destination before publishing.

        The receiving process rechecks its local target. Nothing is broadcast to
        arbitrary client sockets and the client cannot supply the sender identity.
        No successful publish acknowledgement claims that a peer received the signal.
        An unavailable Servers rejects only this signal and keeps the sender.
        """
        async with self._lock:
            sender = self.participants.get(websocket)
            if sender is None or sender.public.participant_id != command.participant_id:
                raise VoiceError("voice_stale_participant")
            if command.target_id == command.participant_id:
                raise VoiceError("voice_peer_unavailable")
            if not await self._signal_authorized(sender):
                await self._remove(sender, self._access_loss_reason(sender))
                raise VoiceError("voice_forbidden")
            if command.target_id not in self._roster(sender.channel_id):
                raise VoiceError("voice_peer_unavailable")
            envelope = RoutedSignal(
                instance_id=self.instance_id,
                server_id=sender.server_id,
                channel_id=sender.channel_id,
                sender=sender.public,
                command=command,
            )
            try:
                await self.adapter.publish(sender.channel_id, envelope.model_dump_json())
            except FanoutPublishError:
                await self._fail_room(sender.channel_id)
                raise VoiceError("voice_unavailable") from None

    async def _authorized(self, participant: LocalParticipant) -> bool:
        """Recheck identity after HTTP awaits so concurrent logout wins admission.

        A successful Servers response authorizes a resource, not the continued
        existence of the login session. Revocation may have fenced the socket while
        that request was outstanding, so both conditions must still hold. An outage
        raises ``ChannelAccessUnavailable`` before any change: no eviction or mute.
        """
        identity = self.connections.identity_for(participant.websocket)
        allowed = bool(
            identity
            and not self.connections.server_is_suspended(participant.server_id)
            and not await self.connections.server_is_deleted(participant.server_id)
            and await self._voice_access_allowed(
                identity[0], participant.channel_id, participant.server_id
            )
        )
        if not allowed or identity is None:
            return False
        can_speak = await self.verifier.can_speak(
            identity[0], participant.channel_id, participant.server_id
        )
        if (
            self.connections.identity_for(participant.websocket) != identity
            or self.connections.server_is_suspended(participant.server_id)
            or await self.connections.server_is_deleted(participant.server_id)
        ):
            return False
        # Older clients cannot enforce capability updates on their outgoing tracks.
        if not can_speak and not participant.supports_listen_only:
            return False
        participant.public = participant.public.model_copy(
            update={
                "can_speak": can_speak,
                "muted": participant.public.muted or not can_speak,
            }
        )
        participant.signal_grant_until = monotonic() + SIGNAL_GRANT_SECONDS
        return True

    async def _signal_authorized(self, participant: LocalParticipant) -> bool:
        """Reuse a recent full grant for signaling instead of asking Servers per frame.

        One negotiation sends an offer, an answer and many ICE candidates (dozens
        with a TURN relay). A Servers decision for each overloaded it and turned its
        timeouts into evictions. Within ``SIGNAL_GRANT_SECONDS`` of a full check only
        local fences run: logout, revocation and suspension still stop signaling at
        once, and permission events recheck via ``revalidate_user``. Accepted cost: a
        missed permission event allows signaling for at most that window.
        """
        if (
            monotonic() < participant.signal_grant_until
            and self.connections.identity_for(participant.websocket) is not None
            and not self.connections.server_is_suspended(participant.server_id)
        ):
            return True
        return await self._authorized(participant)

    async def _sender_may_signal(self, event: RoutedSignal) -> bool:
        """Check a local sender through its own grant; a remote sender per signal."""
        sender, key = event.sender, (event.sender.participant_id, event.sender.user_id)
        for local in self.participants.values():
            if (local.public.participant_id, local.public.user_id) == key:
                return await self._signal_authorized(local)
        return await self._voice_access_allowed(sender.user_id, event.channel_id, event.server_id)

    async def _voice_access_allowed(self, user_id: UUID, channel_id: UUID, server_id: UUID) -> bool:
        """Admit listeners while keeping moderation denial distinct from role grants.

        Servers combines connect_voice with the current moderation restriction.
        Speak is checked separately only to control microphone capability. Every
        use re-queries current authority; no denial is inferred from cached events.
        """
        return (
            await self.verifier.resolve_voice_admission(user_id, channel_id, server_id) is not None
        )

    async def revalidate_server(self, server_id: UUID) -> None:
        """Requery local participants and observers after a server-wide rule notice.

        The event has no affected-member list. Reusing current admission checks
        removes denied voice participation and updates listen-only capabilities
        without closing the login socket or rejoining anyone after a grant.
        Observer delivery has its own current visibility check.
        """
        users = {
            p.public.user_id for p in list(self.participants.values()) if p.server_id == server_id
        }
        for user_id in users:
            await self.revalidate_user(user_id, server_id)
        async with self._lock:
            for channel_id, room in list(self.rooms.items()):
                if room.server_id == server_id:
                    for websocket in list(room.observers):
                        await self._send_observer(websocket, channel_id)

    async def revalidate_user(self, user_id: UUID, server_id: UUID) -> None:
        """Withdraw only local voice participation selected by a permission hint.

        The event does not prove a mute is still effective, so every matching local
        participant is checked against Servers before removal. A positive current
        decision leaves the room unchanged; an unmute never auto-rejoins. Removing a
        participant publishes normal room lifecycle and roster updates but leaves the
        authenticated socket, readable text, and unrelated server rooms intact.
        On outage the participant stays, without a grant until a current decision.
        """
        async with self._lock:
            channels: set[UUID] = set()
            for participant in list(self.participants.values()):
                if participant.public.user_id == user_id and participant.server_id == server_id:
                    channels.add(participant.channel_id)
                    participant.signal_grant_until = 0.0
                    try:
                        allowed = await self._authorized(participant)
                    except ChannelAccessUnavailable:
                        continue  # The resilience layer already logged the outage.
                    if not allowed:
                        await self._remove(participant, "access_revoked")
            for channel_id in channels & self.rooms.keys():
                try:
                    await self._publish_presence(channel_id)
                    await self._send_roster(channel_id)
                except FanoutPublishError:
                    await self._fail_room(channel_id)

    def _access_loss_reason(self, participant: LocalParticipant) -> str:
        """Name the local authorization fence that ended a participant's room."""
        if self.connections.server_is_suspended(participant.server_id):
            return "server_suspended"
        return "access_revoked"

    def _roster(self, channel_id: UUID) -> dict[UUID, Participant]:
        """Exclude expired remote snapshots even between heartbeat ticks."""
        room = self.rooms[channel_id]
        participants = {p.public.participant_id: p.public for p in room.local.values()}
        now = monotonic()
        for presence in room.remote.values():
            if now - presence.received_at < PRESENCE_TTL_SECONDS:
                participants.update({p.participant_id: p for p in presence.snapshot.participants})
        return participants

    async def _send_roster(self, channel_id: UUID) -> None:
        """Send participant rosters and separately authorize each observer delivery.

        Watches never add a participant or grant access to signals. Recheck current
        visibility before emitting any observer IDs, including broker-triggered
        updates, rather than retaining a grant from the initial watch forever.
        """
        room = self.rooms[channel_id]
        roster = sorted(self._roster(channel_id).values(), key=lambda p: p.participant_id)
        event = {
            "type": "voice_participants",
            "server_id": str(room.server_id),
            "channel_id": str(channel_id),
            "participants": [p.model_dump(mode="json") for p in roster],
        }
        for participant in list(room.local.values()):
            try:
                await self._send(participant.websocket, event)
            except (WebSocketDisconnect, RuntimeError):
                # Remove on the next tick without recursively broadcasting rosters.
                self.connections.forget_identity(participant.websocket)
        for websocket in list(room.observers):
            await self._send_observer(websocket, channel_id)

    async def _publish_presence(self, channel_id: UUID, *, request_snapshot: bool = False) -> None:
        """Publish a complete process snapshot; sequences fence delayed duplicates."""
        room = self.rooms[channel_id]
        self._sequence += 1
        event = Presence(
            instance_id=self.instance_id,
            server_id=room.server_id,
            channel_id=channel_id,
            sequence=self._sequence,
            participants=[p.public for p in room.local.values()],
            request_snapshot=request_snapshot,
        )
        await self.adapter.publish(channel_id, event.model_dump_json())

    async def _listen(self, channel_id: UUID) -> None:
        """Validate untrusted broker data; a broken subscription loses admission."""
        try:
            async for raw in self.adapter.subscribe(channel_id):
                try:
                    envelope = VoiceEnvelope.validate_json(raw)
                except ValidationError:
                    logger.warning("Discarding invalid voice envelope")
                    continue
                async with self._lock:
                    room = self.rooms.get(channel_id)
                    if not room or envelope.channel_id != channel_id:
                        continue
                    if envelope.server_id != room.server_id:
                        continue
                    if isinstance(envelope, Presence):
                        await self._receive_presence(room, envelope)
                    else:
                        await self._receive_signal(room, envelope)
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.warning("Voice subscription failed; requiring a new join")
            async with self._lock:
                await self._fail_room(channel_id)

    async def _receive_presence(self, room: Room, event: Presence) -> None:
        """Merge only newer process snapshots and answer explicit discovery requests."""
        if event.instance_id == self.instance_id:
            return
        if event.sequence <= room.sequences.get(event.instance_id, 0):
            return
        room.sequences[event.instance_id] = event.sequence
        room.remote[event.instance_id] = RemotePresence(event, monotonic())
        if event.request_snapshot:
            await self._publish_presence(event.channel_id)
        await self._send_roster(event.channel_id)

    async def _receive_signal(self, room: Room, event: RoutedSignal) -> None:
        """Only a live local destination may receive data from a current room peer.

        The sender must still exist in the unexpired roster. Current checks for both
        users prevent a queued signal from using an old role grant. The target's
        identity is checked again after those awaits, before writing to its socket.
        Compare participant/user identity only: a later microphone declaration must
        not invalidate an already queued offer, answer or ICE candidate. Both checks
        reuse current signal grants; Servers being unavailable drops the signal only.
        """
        roster = self._roster(event.channel_id)
        current_sender = roster.get(event.command.participant_id)
        if current_sender is None or (current_sender.participant_id, current_sender.user_id) != (
            event.sender.participant_id,
            event.sender.user_id,
        ):
            return
        target = next(
            (p for p in room.local.values() if p.public.participant_id == event.command.target_id),
            None,
        )
        if target is None:
            return
        try:
            if not await self._signal_authorized(target):
                await self._remove(target, self._access_loss_reason(target))
                return
            if not await self._sender_may_signal(event):
                return
        except ChannelAccessUnavailable:
            return  # Drop only this signal; an outage is not a revocation.
        if self.connections.identity_for(target.websocket) is None:
            return
        try:
            await self._send(
                target.websocket,
                {
                    "type": "voice_signal",
                    "request_id": str(event.command.request_id),
                    "channel_id": str(event.channel_id),
                    "participant_id": str(event.command.participant_id),
                    "target_id": str(event.command.target_id),
                    "signal": event.command.signal.model_dump(mode="json"),
                },
            )
        except (WebSocketDisconnect, RuntimeError):
            await self._remove(target, "disconnected", notify=False)

    async def maintain(self) -> None:
        """Expire remote leases and republish discovery without persisting state.

        A lost leave or dead instance is repaired within TTL plus a heartbeat tick
        after its last observed snapshot; that lease is the only thing this timer
        maintains. Permissions are no longer re-queried here. Every way a
        participant's authority can change now reaches this process as an event:
        role, assignment, override and ownership changes and manual mutes arrive as
        ``servers.permissions_changed.v1`` (``revalidate_server`` /
        ``revalidate_user``); a mute's natural expiry arrives as the scheduled
        ``server.member.mute_updated`` live event; membership loss, suspension,
        deletion and logout evict the socket. Admission and every signal still
        check current authority with Servers, so a missed event cannot grant access.
        """
        async with self._lock:
            for channel_id, room in list(self.rooms.items()):
                now = monotonic()
                room.remote = {
                    key: value
                    for key, value in room.remote.items()
                    if now - value.received_at < PRESENCE_TTL_SECONDS
                }
                try:
                    await self._publish_presence(channel_id, request_snapshot=True)
                    await self._send_roster(channel_id)
                except FanoutPublishError:
                    await self._fail_room(channel_id)

    async def _run_heartbeat(self) -> None:
        """Refresh room discovery and expire leases for the lifespan of this process."""
        while True:
            await asyncio.sleep(HEARTBEAT_SECONDS)
            await self.maintain()

    async def _fail_room(self, channel_id: UUID) -> None:
        """Withdraw local admission on transport failure; remote copies expire."""
        room = self.rooms.get(channel_id)
        if room is None:
            return
        for participant in list(room.local.values()):
            self.participants.pop(participant.websocket, None)
            with suppress(WebSocketDisconnect, RuntimeError):
                await self._send(
                    participant.websocket,
                    {
                        "type": "voice_left",
                        "participant_id": str(participant.public.participant_id),
                        "reason": "unavailable",
                    },
                )
        room.local.clear()
        for websocket in list(room.observers):
            await self._drop_watch(websocket, channel_id, "unavailable")
        if channel_id in self.rooms:
            await self._release_room(channel_id)

    async def _release_room(self, channel_id: UUID) -> None:
        """Cancel the listener before releasing its transient queue.

        The adapter retains failed cleanup handles for a later retry. A release
        failure must not retain participants or silently grant a new admission.
        """
        room = self.rooms.pop(channel_id, None)
        if room and room.listener and room.listener is not asyncio.current_task():
            room.listener.cancel()
            await asyncio.gather(room.listener, return_exceptions=True)
        try:
            await self.adapter.release_subscription(channel_id)
        except Exception:
            self._pending_release.add(channel_id)
            logger.warning("Voice subscription cleanup failed")

    @staticmethod
    async def _send(websocket: WebSocket, event: dict) -> None:
        """Bound writes so a stalled client cannot indefinitely hold the room lock.

        Room transitions serialize local state and socket events. An unlimited write
        would also block departure and revocation for other participants. Translating
        timeout to a socket failure makes the caller withdraw that admission.
        """
        try:
            async with asyncio.timeout(SOCKET_WRITE_SECONDS):
                await websocket.send_json(event)
        except TimeoutError:
            raise RuntimeError("voice socket write timed out") from None

    async def close(self) -> None:
        """Stop renewal, announce departure when possible, then close the adapter."""
        if self._heartbeat:
            self._heartbeat.cancel()
            await asyncio.gather(self._heartbeat, return_exceptions=True)
        async with self._lock:
            for channel_id, room in list(self.rooms.items()):
                for websocket in list(room.observers):
                    await self._drop_watch(websocket, channel_id, "shutdown")
            for participant in list(self.participants.values()):
                await self._remove(participant, "shutdown")
        await self.adapter.close()
