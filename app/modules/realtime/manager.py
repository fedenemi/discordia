"""Join process-local WebSockets to transient cross-process channel delivery.

The manager owns socket identity indexes, one listener task per active channel, and
the handoff from durable reconnect history to live events. The fan-out adapter owns
broker resources, while the router owns authentication and channel authorization.
Keeping those boundaries separate prevents broker delivery from becoming either a
permission decision or a second message history.
"""

from __future__ import annotations

import asyncio
import json
import logging
from collections import defaultdict
from contextlib import aclosing, suppress
from dataclasses import dataclass, field
from typing import TYPE_CHECKING
from uuid import UUID

from fastapi import WebSocket, WebSocketDisconnect
from pymongo.errors import PyMongoError

from app.core.request_context import start_shared_task
from app.integrations.channel_access import (
    ChannelAccessUnavailable,
    ChannelAccessVerifier,
    DefaultChannelAccessVerifier,
)
from app.modules.messages.exceptions import (
    ServerDeletionContractError,
    ServerStreamFencedError,
)
from app.modules.messages.reaction_schemas import ReactionUpdatedEvent
from app.modules.realtime.adapter import FanoutAdapter
from app.modules.realtime.schemas import (
    ChannelDeletedErrorEvent,
    ErrorEvent,
    MessageDeletedEvent,
    MessageUpdatedEvent,
    ServerDeletedErrorEvent,
    ServerSuspendedErrorEvent,
)

if TYPE_CHECKING:
    from app.modules.messages.repository import MessageRepository
    from app.modules.realtime.navigation import NavigationWatches
    from app.modules.realtime.notification_feed import NotificationFeed
    from app.modules.realtime.settings import SettingsSubscriptions
    from app.modules.realtime.voice import VoiceRooms

logger = logging.getLogger(__name__)


class AlreadySubscribedError(RuntimeError):
    """Reject a second recovery state machine for the same socket and channel.

    Reusing the existing entry would let two high-water snapshots and replay loops
    mutate one delivery cursor concurrently. The router converts this internal
    invariant failure into an explicit client error instead of silently restarting or
    interleaving recovery.
    """


class ServerSuspendedError(RuntimeError):
    """Reject a subscription while its owning server remains suspended.

    The router normally learns this from its synchronous Servers admission call.
    This local fence closes the short race where that call granted access just
    before the durable suspension event reached this process.
    """


class LiveSequenceGapError(RuntimeError):
    """Stop transient delivery when the next durable sequence is missing.

    RabbitMQ fan-out is not the history source and concurrent publishers may arrive
    out of order. Advancing the cursor over a gap would permanently hide a message, so
    the listener removes only this channel subscription and tells the client to replay
    from MongoDB using its last confirmed sequence.
    """


class ServerDeletedError(RuntimeError):
    """Reject admission to a server protected by a terminal deletion fence."""


@dataclass
class _LocalSubscription:
    """Hold the ordering state for one socket's channel subscription.

    ``delivery_lock`` prevents history completion and the live listener from writing
    concurrently. While ``recovering`` is true, live events are buffered; after the
    MongoDB high-water snapshot is replayed, sequences at or below that snapshot are
    discarded and only newer events are released.
    """

    websocket: WebSocket
    recovering: bool
    server_id: UUID | None = None
    buffered_events: list[str] = field(default_factory=list)
    last_sequence: int | None = None
    delivery_lock: asyncio.Lock = field(default_factory=asyncio.Lock)


class ConnectionManager:
    """Track local sockets and bridge them to one fan-out subscription per channel.

    The manager owns process-local indexes and listener tasks; the adapter owns
    cross-process delivery. One listener per active channel avoids duplicate broker
    subscriptions inside a process while every process still receives its own copy.

    Subscription setup and teardown are serialized because the first and last socket
    change broker ownership. Failed cleanup leaves an empty marker so later revocation
    or subscription work retries release instead of losing the external resource.
    """

    def __init__(
        self,
        adapter: FanoutAdapter,
        repository: MessageRepository | None = None,
        access_verifier: ChannelAccessVerifier | None = None,
    ) -> None:
        self.adapter = adapter
        self._access_verifier = access_verifier or DefaultChannelAccessVerifier()
        self.voice: VoiceRooms | None = None
        self.navigation: NavigationWatches | None = None
        self.settings: SettingsSubscriptions | None = None
        self.gateway = None
        self._repository = repository
        self.server_activity = None
        self.direct = None
        self.calls = None
        self.presence = None
        self._subscriptions: defaultdict[UUID, dict[WebSocket, _LocalSubscription]] = defaultdict(
            dict
        )
        self._deleted_servers: dict[UUID, UUID] = {}
        self._listener_tasks: dict[UUID, asyncio.Task[None]] = {}
        # Map channel_id -> owning server reported by the Servers admission decision.
        self._channel_servers: dict[UUID, UUID] = {}
        # Highest applied Servers access version per server (suspension fence).
        self._server_access_versions: dict[UUID, int] = {}
        # Servers currently suspended according to the latest local event.
        self._suspended_servers: set[UUID] = set()
        # Serialize version fences while an event evicts local state.
        self._server_access_lock = asyncio.Lock()
        # Serialize first-subscriber setup so one process creates one broker queue.
        self._subscription_lock = asyncio.Lock()
        self._user_sockets: defaultdict[UUID, set[WebSocket]] = defaultdict(set)
        self._session_sockets: defaultdict[tuple[UUID, UUID], set[WebSocket]] = defaultdict(set)
        self._socket_identities: dict[WebSocket, tuple[UUID, UUID]] = {}
        self._revoked_sockets: set[WebSocket] = set()
        self._socket_write_locks: dict[WebSocket, asyncio.Lock] = {}
        self.notification_feed: NotificationFeed | None = None

    def connect(self, websocket: WebSocket, user_id: UUID, session_id: UUID) -> None:
        """Index an accepted socket under Gateway's trusted user and session identity.

        The manager does not authenticate this value; the router accepts only the
        headers injected by Gateway. User indexing supports membership removal, while
        session indexing prevents logout on one device from evicting other valid
        sessions belonging to the same account.
        """
        self._user_sockets[user_id].add(websocket)
        self._session_sockets[(user_id, session_id)].add(websocket)
        self._socket_identities[websocket] = (user_id, session_id)
        self._socket_write_locks.setdefault(websocket, asyncio.Lock())

    def socket_identity(self, websocket: WebSocket) -> tuple[UUID, UUID] | None:
        """Return only the Gateway identity already recorded for an accepted socket."""
        return self._socket_identities.get(websocket)

    def connected_sockets(self) -> list[WebSocket]:
        """Snapshot accepted local sockets for process-owned notification selection."""
        return list(self._socket_identities)

    def write_lock_for(self, websocket: WebSocket) -> asyncio.Lock:
        """Return the one write-ordering boundary shared by chat and notifications.

        A WebSocket is a single ordered transport even when it carries independent
        channel and unread controls. Sharing the lock prevents concurrent JSON writes
        from interleaving frames or reordering a recovery handoff with chat delivery.
        """
        return self._socket_write_locks.setdefault(websocket, asyncio.Lock())

    async def send_json(self, websocket: WebSocket, value: object) -> None:
        """Serialize router-owned envelopes with live chat and notification writes."""
        async with self.write_lock_for(websocket):
            await websocket.send_json(value)

    async def record_server_activity(self, websocket: WebSocket, server_id: UUID) -> None:
        """Record only this socket's current actor through the durable repository.

        Standalone/test managers without persistence cannot manufacture coverage.
        Voice admission rechecks its captured identity after this awaited boundary.
        """
        identity = self.identity_for(websocket)
        if identity is not None and self.server_activity is not None:
            async with asyncio.timeout(5):
                await self.server_activity.record_activity(server_id, identity[0])

    def identity_for(self, websocket: WebSocket) -> tuple[UUID, UUID] | None:
        """Hide revoked identity while keeping cleanup indexes available for retries.

        Voice checks this before and after external permission calls. A successful
        resource decision cannot revive a socket fenced by concurrent session logout.
        """
        return (
            None if websocket in self._revoked_sockets else self._socket_identities.get(websocket)
        )

    def server_is_suspended(self, server_id: UUID) -> bool:
        """Return the last suspension state applied for one server in this process.

        This is a local admission fence, not a replacement for the synchronous
        Servers authorization decision. It only closes the event-versus-admission
        race after Servers has already published a committed suspension.
        """
        return server_id in self._suspended_servers

    async def server_is_deleted(self, server_id: UUID) -> bool:
        """Check the process fence first and the durable fence after a restart."""
        if server_id in self._deleted_servers:
            return True
        return bool(
            self._repository is not None and await self._repository.server_is_deleted(server_id)
        )

    def forget_identity(self, websocket: WebSocket) -> None:
        """Remove one socket from both revocation indexes atomically in this task.

        The reverse identity map is the source for both keys. Empty sets are deleted so
        a later revocation is an idempotent no-op and cannot retain closed WebSocket
        objects for the process lifetime.
        """
        self._revoked_sockets.discard(websocket)
        identity = self._socket_identities.pop(websocket, None)
        if identity is None:
            return
        user_id, session_id = identity
        self._user_sockets[user_id].discard(websocket)
        if not self._user_sockets[user_id]:
            del self._user_sockets[user_id]
        session_key = (user_id, session_id)
        self._session_sockets[session_key].discard(websocket)
        if not self._session_sockets[session_key]:
            del self._session_sockets[session_key]

    async def disconnect(self, websocket: WebSocket) -> None:
        """Remove a closed socket from identity and channel indexes.

        Channel cleanup may close a broker resource when this was the final local
        subscriber. Such failures are allowed to propagate so callers do not mistake
        an incomplete resource release for a clean disconnect.
        """
        presence_error = None
        if self.presence is not None:
            try:
                await self.presence.disconnect(websocket)
            except PyMongoError as error:
                # Continue releasing other socket resources; the lease remains bounded
                # and the presence maintenance task retries its deletion.
                presence_error = error
        self.forget_identity(websocket)
        if self.calls is not None:
            await self.calls.disconnect(websocket)
        if self.direct is not None:
            await self.direct.disconnect(websocket)
        if self.settings is not None:
            self.settings.disconnect(websocket)
        if self.gateway is not None:
            self.gateway.disconnect(websocket)
        if self.navigation is not None:
            self.navigation.disconnect(websocket)
        if self.voice is not None:
            await self.voice.disconnect(websocket)
        if self.notification_feed is not None:
            await self.notification_feed.disconnect(websocket)
        await self.unsubscribe_all(websocket)
        self._socket_write_locks.pop(websocket, None)
        if presence_error is not None:
            raise presence_error

    async def _evict_sockets(
        self,
        sockets: list[WebSocket],
        *,
        notify_access_revoked: bool = True,
        voice_reason: str = "access_revoked",
    ) -> None:
        """Close selected sockets while keeping failed cleanup retryable.

        Socket closure is attempted even when broker cleanup fails; authorization must
        not remain active merely because queue teardown is unhealthy. A failed cleanup
        keeps the identity indexes intact and is re-raised so RabbitMQ requeues the
        revocation. On redelivery cleanup is retried for the already-closed socket.
        """
        cleanup_error: Exception | None = None
        for ws in sockets:
            self._revoked_sockets.add(ws)
            cleanup_succeeded = False
            try:
                if self.presence is not None:
                    await self.presence.disconnect(ws)
                if self.calls is not None:
                    await self.calls.disconnect(ws)
                if self.direct is not None:
                    await self.direct.disconnect(ws)
                if self.settings is not None:
                    self.settings.disconnect(ws)
                if self.navigation is not None:
                    self.navigation.disconnect(ws)
                if self.voice is not None:
                    await self.voice.disconnect(ws, voice_reason)
                if self.notification_feed is not None:
                    await self.notification_feed.disconnect(ws)
                await self.unsubscribe_all(ws)
                cleanup_succeeded = True
            except Exception as exc:
                cleanup_error = cleanup_error or exc
            try:
                if notify_access_revoked:
                    err = ErrorEvent(code="forbidden", message="Access revoked")
                    await self.send_json(ws, err.model_dump(mode="json"))
                await ws.close(code=1008)
            except (WebSocketDisconnect, RuntimeError):
                pass
            if cleanup_succeeded:
                self.forget_identity(ws)
                self._socket_write_locks.pop(ws, None)
        if cleanup_error is not None:
            raise cleanup_error

    async def handle_membership_revocation(self, user_id: UUID) -> None:
        """Evict community transports; keep private-only authenticated endpoints.

        Membership loss is not logout or loss of DM/contact authorization. Mixed
        transports retain user-wide eviction, including pending admissions. Cleanup
        failures still propagate so RabbitMQ requeues incomplete enforcement.
        """
        sockets = self._user_sockets.get(user_id, set())
        await self._evict_sockets(
            [ws for ws in sockets if self.calls is None or not self.calls.private_only(ws)]
        )

    async def handle_session_revocation(self, user_id: UUID, session_id: UUID) -> None:
        """Evict only sockets authenticated by the session that Users revoked.

        A user may be logged in on several devices. The event's stable session ID is
        therefore part of the enforcement key; user-wide eviction would incorrectly
        log out unrelated valid sessions.
        """
        await self._evict_sockets(list(self._session_sockets.get((user_id, session_id), set())))

    async def handle_channel_deletion(
        self, channel_id: UUID, server_id: UUID, deletion_event_id: UUID
    ) -> None:
        """Evict local subscriptions to a deleted channel, fence stream, and notify sockets."""
        if self.voice is not None:
            await self.voice.close_channel(channel_id)
        if self._repository is not None:
            try:
                await self._repository.fence_channel_stream(
                    channel_id=channel_id,
                    server_id=server_id,
                    deletion_event_id=deletion_event_id,
                )
            except ServerStreamFencedError:
                return

        async with self._subscription_lock:
            channel_subs = self._subscriptions.pop(channel_id, None)
            self._channel_servers.pop(channel_id, None)
            task = self._listener_tasks.pop(channel_id, None)
            if task is not None and task is not asyncio.current_task():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
            try:
                await self.adapter.release_subscription(channel_id)
            except Exception:
                self._subscriptions[channel_id] = {}
                raise
            self._channel_servers.pop(channel_id, None)

        if channel_subs:
            event = ChannelDeletedErrorEvent(channel_id=channel_id).model_dump(mode="json")
            for sub in list(channel_subs.values()):
                with suppress(WebSocketDisconnect, RuntimeError):
                    await self.send_json(sub.websocket, event)

    async def handle_server_deletion(self, server_id: UUID, deletion_event_id: UUID) -> None:
        """Fence a server locally and withdraw only its process-owned resources."""
        previous = self._deleted_servers.setdefault(server_id, deletion_event_id)
        if previous != deletion_event_id:
            raise ServerDeletionContractError(
                f"Server {server_id} received conflicting deletion events"
            )
        if self._repository is not None:
            await self._repository.fence_server_stream(server_id, deletion_event_id)

        sockets: set[WebSocket] = set()
        if self.settings is not None:
            sockets.update(await self.settings.revoke_server(server_id))
        if self.navigation is not None:
            navigation_sockets = self.navigation.sockets_for_server(server_id)
            sockets.update(navigation_sockets)
            for websocket in navigation_sockets:
                self.navigation.disconnect(websocket)
        if self.notification_feed is not None:
            sockets.update(await self.notification_feed.revoke_server(server_id))
        if self.voice is not None:
            sockets.update(await self.voice.close_server(server_id, "server_deleted"))
        for channel_id in self._server_channels(server_id):
            sockets.update(await self._evict_server_channel(channel_id))

        event = ServerDeletedErrorEvent(server_id=server_id).model_dump(mode="json")
        for websocket in sockets:
            with suppress(WebSocketDisconnect, RuntimeError):
                await self.send_json(websocket, event)

    def _server_channels(self, server_id: UUID) -> list[UUID]:
        """Snapshot locally bound text channels for one server."""
        return [
            channel_id
            for channel_id, owner_server_id in self._channel_servers.items()
            if owner_server_id == server_id
        ]

    async def _evict_server_channel(self, channel_id: UUID) -> set[WebSocket]:
        """Release one deleted server's text subscription and retain retry state."""
        async with self._subscription_lock:
            subscriptions = self._subscriptions.pop(channel_id, None)
            owner_server_id = self._channel_servers.pop(channel_id)
            task = self._listener_tasks.pop(channel_id, None)
            if task is not None and task is not asyncio.current_task():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
            try:
                await self.adapter.release_subscription(channel_id)
            except Exception:
                self._subscriptions[channel_id] = {}
                self._channel_servers[channel_id] = owner_server_id
                raise
        return {sub.websocket for sub in (subscriptions or {}).values()}

    async def handle_permissions_changed(self, user_id: UUID, server_id: UUID) -> None:
        """Revalidate only this process's affected voice participants.

        Servers remains the authorization authority: the broker payload is an
        invalidation hint, so duplicates and delayed messages simply cause another
        current ``speak`` query. Unlike membership or session revocation, a mute
        preserves the authenticated WebSocket, text subscriptions, and watches; only
        voice participation in the named server can be withdrawn.
        """
        if self.voice is not None:
            await self.voice.revalidate_user(user_id, server_id)
        if self.notification_feed is not None:
            # The channels this user may see in the server can have changed too.
            await self.notification_feed.refresh_servers({server_id}, user_id)

    async def handle_navigation_changed(self, server_id: UUID, access_version: int) -> None:
        """Revalidate local channel resources, then forward a navigation revision hint.

        A server-scoped notice contains no grant result. Requery current Servers
        authority for text and voice before notifying watches; stale notices must
        never restore an old grant. Each process receives its own broker copy.
        Removing one channel keeps this login and unrelated resources usable.
        """
        for channel_id, owner_id in list(self._channel_servers.items()):
            if owner_id != server_id:
                continue
            for subscription in list(self._subscriptions.get(channel_id, {}).values()):
                async with subscription.delivery_lock:
                    await self._check_channel_access(channel_id, subscription)
        if self.voice is not None:
            await self.voice.revalidate_server(server_id)
        if self.navigation is not None:
            await self.navigation.invalidate(server_id, access_version)
        if self.notification_feed is not None:
            # A channel was added, removed or hidden: unread scopes follow at once
            # instead of waiting for a periodic recheck.
            await self.notification_feed.refresh_servers({server_id})

    async def _check_channel_access(
        self,
        channel_id: UUID,
        subscription: _LocalSubscription,
    ) -> bool:
        """Recheck scoped delivery and retire only a denied or unavailable subscription.

        Broker notices can lag; every protected delivery rechecks authority here.
        Provider failure retires this subscription instead of leaking or skipping
        content. Identity and subscription are checked after HTTP awaits. Admission
        scope stays on the subscription after its index disappears. The caller owns
        the shared socket write lock; reacquiring it here would deadlock delivery.
        """
        server_id = subscription.server_id
        if server_id is None:
            return True
        websocket = subscription.websocket
        identity = self.identity_for(websocket)
        if identity is None or (
            self._subscriptions.get(channel_id, {}).get(websocket) is not subscription
        ):
            return False
        code = "forbidden"
        try:
            decision = await self._access_verifier.get_channel_decision(
                identity[0],
                channel_id,
                server_id,
            )
        except ChannelAccessUnavailable:
            decision, code = None, "delivery_unavailable"
        if (
            self.identity_for(websocket) != identity
            or self._subscriptions.get(channel_id, {}).get(websocket) is not subscription
        ):
            return False
        if decision is not None and decision.text_channel:
            return True
        await self.unsubscribe(websocket, channel_id)
        with suppress(WebSocketDisconnect, RuntimeError, TimeoutError):
            async with asyncio.timeout(4):
                await websocket.send_json(
                    {
                        "type": "error",
                        "code": code,
                        "channel_id": str(channel_id),
                        "message": "Channel access is unavailable",
                    },
                )
        return False

    async def handle_activity_preference_changed(self, user_id: UUID, version: int) -> None:
        """Treat Users' committed event only as a hint to reread its current preference."""
        if self.presence is not None:
            await self.presence.preference_changed(user_id, version)

    async def handle_settings_changed(self, server_id: UUID, settings_version: int) -> None:
        """Deliver metadata hints only after the settings coordinator rechecks membership."""
        if self.settings is not None:
            await self.settings.invalidate(server_id, settings_version)

    def settings_consumer_bound(self, bound: bool) -> None:
        """Gate new settings baselines on this instance's actual consumer binding."""
        if self.settings is not None:
            self.settings.bound = bound

    async def handle_settings_queue_loss(self) -> None:
        """Retire settings baselines before a consumer can recover its bindings."""
        if self.settings is not None:
            await self.settings.queue_reset()

    async def handle_server_access_changed(
        self, server_id: UUID, *, suspended: bool, access_version: int
    ) -> None:
        """Apply one versioned Servers suspension decision to local state.

        Servers increments ``access_version`` on every suspension change, so the
        fence makes duplicate and out-of-order deliveries idempotent within this
        process. A current synchronous grant can advance the same fence after a
        restart, so a stale redelivered suspension cannot block an active server
        forever. Suspension evicts server-scoped subscriptions and voice admission
        without fencing or purging durable history. Reactivation clears the local
        admission fence; clients then re-subscribe and the synchronous admission
        decision admits them again.
        Exceptions cross this boundary so the consumer requeues a partially
        applied suspension instead of acknowledging it.
        """
        async with self._server_access_lock:
            if access_version <= self._server_access_versions.get(server_id, 0):
                return
            if suspended:
                # Set this before yielding to cleanup so a concurrent admission
                # cannot slip in after the event has reached this process.
                self._suspended_servers.add(server_id)
                await self._suspend_server_sessions(server_id)
            else:
                self._suspended_servers.discard(server_id)
            self._server_access_versions[server_id] = access_version

    async def observe_server_access_grant(self, server_id: UUID, access_version: int) -> None:
        """Reconcile the local fence with a current positive Servers decision.

        Only a strictly newer grant clears suspension. An old permission response
        therefore cannot overtake a newer suspension event, while a current grant
        can heal a stale redelivery after this process restarted.
        """
        async with self._server_access_lock:
            if access_version <= self._server_access_versions.get(server_id, 0):
                return
            self._suspended_servers.discard(server_id)
            self._server_access_versions[server_id] = access_version

    async def _evict_suspended_channel(
        self, channel_id: UUID, server_id: UUID
    ) -> tuple[dict[WebSocket, _LocalSubscription] | None, Exception | None]:
        """Remove one channel, retaining a scoped retry marker on release failure."""
        async with self._subscription_lock:
            channel_subs = self._subscriptions.pop(channel_id, None)
            self._channel_servers.pop(channel_id, None)
            task = self._listener_tasks.pop(channel_id, None)
            if task is not None and task is not asyncio.current_task():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
            try:
                await self.adapter.release_subscription(channel_id)
            except Exception as exc:
                # Access remains revoked. The marker only makes broker cleanup
                # retryable when RabbitMQ redelivers this suspension event.
                self._subscriptions[channel_id] = {}
                self._channel_servers[channel_id] = server_id
                return channel_subs, exc
        return channel_subs, None

    async def _suspend_server_sessions(self, server_id: UUID) -> None:
        """Evict every local subscription and voice room owned by one server.

        Affected global sockets are closed after their server-scoped notifications,
        so their remaining subscriptions and voice state are cleaned consistently.
        A failed broker release restores both the cleanup marker and the owning
        server record, so the requeued event retries the same channel instead of
        silently losing it.
        """
        affected_sockets: set[WebSocket] = set()
        if self.settings is not None:
            affected_sockets.update(await self.settings.revoke_server(server_id))
        if self.navigation is not None:
            affected_sockets.update(self.navigation.sockets_for_server(server_id))
        if self.voice is not None:
            affected_sockets.update(self.voice.sockets_for_server(server_id))
            await self.voice.close_server(server_id, "server_suspended")
        suspended_channels = [
            channel for channel, owner in self._channel_servers.items() if owner == server_id
        ]
        evicted: list[tuple[UUID, dict[WebSocket, _LocalSubscription] | None]] = []
        cleanup_error: Exception | None = None
        for channel_id in suspended_channels:
            channel_subs, release_error = await self._evict_suspended_channel(channel_id, server_id)
            cleanup_error = cleanup_error or release_error
            evicted.append((channel_id, channel_subs))
            if channel_subs:
                affected_sockets.update(sub.websocket for sub in channel_subs.values())
        for channel_id, channel_subs in evicted:
            if channel_subs:
                event = ServerSuspendedErrorEvent(
                    channel_id=channel_id, server_id=server_id
                ).model_dump(mode="json")
                for sub in list(channel_subs.values()):
                    with suppress(WebSocketDisconnect, RuntimeError):
                        await self.send_json(sub.websocket, event)
        socket_cleanup_error: Exception | None = None
        try:
            await self._evict_sockets(
                list(affected_sockets),
                notify_access_revoked=False,
                voice_reason="disconnected",
            )
        except Exception as exc:
            socket_cleanup_error = exc
        if cleanup_error is not None:
            raise cleanup_error
        if socket_cleanup_error is not None:
            raise socket_cleanup_error

    def is_subscribed(self, websocket: WebSocket, channel_id: UUID) -> bool:
        """Probe whether one socket is currently actively subscribed to a channel."""
        return websocket in self._subscriptions.get(channel_id, {})

    async def _require_active_server(self, server_id: UUID | None) -> None:
        """Reject a durable or process-local terminal fence before broker setup."""
        if server_id is not None and await self.server_is_deleted(server_id):
            raise ServerDeletedError(f"Server {server_id} is deleted")

    def _validate_server_subscription(self, server_id: UUID | None, channel_id: UUID) -> None:
        """Recheck the local fence and stable channel ownership while holding the lock."""
        if server_id is not None and server_id in self._deleted_servers:
            raise ServerDeletedError(f"Server {server_id} is deleted")
        owner = self._channel_servers.get(channel_id)
        if owner is not None and server_id is not None and owner != server_id:
            raise ServerDeletedError(f"Channel {channel_id} has conflicting ownership")

    async def subscribe(
        self,
        websocket: WebSocket,
        channel_id: UUID,
        *,
        recovering: bool = False,
        server_id: UUID | None = None,
    ) -> None:
        """Attach a socket after making this process's live binding available.

        The subscription lock gives first-subscriber setup a single owner. Broker
        preparation happens before local admission, and a retained cleanup marker is
        released before replacement, so callers never receive success for a stale or
        missing process queue. ``recovering`` causes live arrivals to buffer until the
        router completes its durable-history handoff. ``server_id`` records the owning
        server from the admission decision so server-scoped enforcement can find these
        subscriptions later; None leaves the channel unscoped.
        """
        await self._require_active_server(server_id)
        async with self._subscription_lock:
            self._validate_server_subscription(server_id, channel_id)
            if server_id is not None and self.server_is_suspended(server_id):
                raise ServerSuspendedError(f"server {server_id} is suspended")
            if websocket in self._subscriptions.get(channel_id, {}):
                raise AlreadySubscribedError(f"socket is already subscribed to {channel_id}")
            if (
                channel_id in self._subscriptions
                and not self._subscriptions[channel_id]
                and channel_id not in self._listener_tasks
            ):
                # A prior final-subscriber cleanup failed. Finish releasing that
                # retained adapter resource before creating a replacement listener.
                await self.adapter.release_subscription(channel_id)
                self._subscriptions.pop(channel_id, None)
            # Prepare before retaining the socket: a broker failure must not leave a
            # local subscription that never receives cross-process events.
            prepared_here = channel_id not in self._listener_tasks
            if prepared_here:
                await self.adapter.prepare_subscription(channel_id)
            # Broker preparation yields control. A suspension or deletion event may
            # have installed its local fence before the channel had an owning-server
            # record for the eviction sweep. Recheck before retaining the socket.
            server_deleted = server_id is not None and server_id in self._deleted_servers
            server_suspended = server_id is not None and self.server_is_suspended(server_id)
            if server_deleted or server_suspended:
                if prepared_here:
                    try:
                        await self.adapter.release_subscription(channel_id)
                    except Exception:
                        # Keep only a retry marker. No socket gains access, while
                        # redelivery can still find and release the broker resource.
                        self._subscriptions[channel_id] = {}
                        self._channel_servers[channel_id] = server_id
                if server_deleted:
                    raise ServerDeletedError(f"Server {server_id} is deleted")
                raise ServerSuspendedError(f"server {server_id} is suspended")
            self._subscriptions[channel_id][websocket] = _LocalSubscription(
                websocket=websocket,
                recovering=recovering,
                server_id=server_id,
                delivery_lock=self.write_lock_for(websocket),
            )
            if server_id is not None:
                self._channel_servers[channel_id] = server_id
            if channel_id not in self._listener_tasks:
                self._listener_tasks[channel_id] = start_shared_task(
                    self._listen_to_adapter(channel_id)
                )

    async def complete_recovery(
        self,
        websocket: WebSocket,
        channel_id: UUID,
        *,
        through_sequence: int,
    ) -> None:
        """Atomically move one socket from durable replay to live delivery.

        The router has already sent history through ``through_sequence``. Under the
        per-socket delivery lock, buffered events are sorted, duplicates at or below
        that high-water mark are dropped by :meth:`_deliver`, and newer events are sent
        before normal live writes resume. This closes the query-to-listen race without
        claiming exactly-once network delivery.
        """
        subscription = self._subscriptions.get(channel_id, {}).get(websocket)
        if subscription is None:
            return
        async with subscription.delivery_lock:
            subscription.last_sequence = through_sequence
            buffered = sorted(
                subscription.buffered_events,
                key=lambda event: self._event_sequence(event) or 0,
            )
            subscription.buffered_events.clear()
            for message_json in buffered:
                await self._deliver(channel_id, subscription, message_json)
            subscription.recovering = False

    async def unsubscribe(self, websocket: WebSocket, channel_id: UUID) -> None:
        """Remove one socket and release the channel when it was the last local user.

        Listener cancellation and adapter release occur while first/last-subscriber
        transitions are serialized. If release fails, an empty subscription entry is
        restored as a retry marker; dropping that marker could leak a broker channel
        and let future admission reuse uncertain state. The owning-server record
        survives that failure so a retried cleanup or a later server-scoped sweep can
        still find the channel.
        """
        async with self._subscription_lock:
            subscriptions = self._subscriptions.get(channel_id)
            if subscriptions is None:
                return
            subscriptions.pop(websocket, None)
            if subscriptions:
                return
            del self._subscriptions[channel_id]
            owner_server_id = self._channel_servers.pop(channel_id, None)
            task = self._listener_tasks.pop(channel_id, None)
            if task is not None and task is not asyncio.current_task():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
            try:
                await self.adapter.release_subscription(channel_id)
            except Exception:
                # Keep a cleanup marker so a retried disconnect/revocation can
                # attempt to release the adapter resource again.
                self._subscriptions[channel_id] = {}
                if owner_server_id is not None:
                    self._channel_servers[channel_id] = owner_server_id
                raise
            self._channel_servers.pop(channel_id, None)

    async def unsubscribe_all(self, websocket: WebSocket) -> None:
        """Apply final-subscriber cleanup to every channel owned by one socket.

        A snapshot of channel identifiers permits :meth:`unsubscribe` to mutate the
        indexes safely. The first cleanup failure propagates so revocation delivery can
        be retried rather than falsely acknowledged.
        """
        channels = list(self._subscriptions.keys())
        for channel_id in channels:
            await self.unsubscribe(websocket, channel_id)

    async def _listen_to_adapter(self, channel_id: UUID) -> None:
        """Own the single process-level listener for an active channel.

        Live events are either buffered for recovering sockets or delivered under each
        socket's ordering lock. A socket write failure removes only that subscriber.
        An adapter failure removes all affected local subscriptions, reports temporary
        delivery loss, and retries adapter release under the subscription lock; failed
        release leaves an empty marker for the next operation to finish.
        """
        try:
            async with aclosing(self.adapter.subscribe(channel_id)) as messages:
                async for message_json in messages:
                    subscriptions = list(self._subscriptions.get(channel_id, {}).values())
                    for subscription in subscriptions:
                        try:
                            async with subscription.delivery_lock:
                                if subscription.recovering:
                                    subscription.buffered_events.append(message_json)
                                else:
                                    await self._deliver(channel_id, subscription, message_json)
                        except LiveSequenceGapError as exc:
                            logger.warning(
                                "Live sequence gap for channel %s, removing subscriber: %s",
                                channel_id,
                                exc,
                            )
                            with suppress(WebSocketDisconnect, RuntimeError):
                                error = ErrorEvent(
                                    code="delivery_unavailable",
                                    message=(
                                        "Live delivery gap detected; "
                                        "recover from your last sequence"
                                    ),
                                )
                                await self.send_json(
                                    subscription.websocket, error.model_dump(mode="json")
                                )
                            await self.unsubscribe(subscription.websocket, channel_id)
                        except (WebSocketDisconnect, RuntimeError) as exc:
                            logger.warning(
                                "WebSocket send failed for channel %s, removing subscriber: %s",
                                channel_id,
                                exc,
                            )
                            await self.unsubscribe(subscription.websocket, channel_id)
                    if self._listener_tasks.get(channel_id) is not asyncio.current_task():
                        return
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.error("Fan-out listener failed for channel %s: %s", channel_id, exc)
            async with self._subscription_lock:
                subscriptions = list(self._subscriptions.pop(channel_id, {}).values())
                self._listener_tasks.pop(channel_id, None)
                try:
                    await self.adapter.release_subscription(channel_id)
                except Exception as cleanup_exc:
                    # Any listener failure may leave an adapter channel retained by
                    # its generator cleanup. Keep an explicit marker so the next
                    # subscribe retries release before preparing a replacement.
                    self._subscriptions[channel_id] = {}
                    logger.error(
                        "Fan-out cleanup failed for channel %s: %s",
                        channel_id,
                        cleanup_exc,
                    )
                else:
                    self._channel_servers.pop(channel_id, None)
            error = ErrorEvent(
                code="delivery_unavailable",
                message="Live channel delivery is temporarily unavailable",
            ).model_dump(mode="json")
            for subscription in subscriptions:
                with suppress(WebSocketDisconnect, RuntimeError):
                    await self.send_json(subscription.websocket, error)
        finally:
            if self._listener_tasks.get(channel_id) is asyncio.current_task():
                self._listener_tasks.pop(channel_id, None)

    @staticmethod
    def _event_sequence(message_json: str) -> int | None:
        """Extract the ordering key without turning malformed live data into a crash.

        The broker payload is still an external boundary. Missing or invalid sequence
        data returns ``None`` and therefore cannot advance the deduplication cursor.
        Schema validation at publication remains the primary contract enforcement.
        """
        try:
            sequence = json.loads(message_json)["message"]["sequence"]
        except (KeyError, TypeError, ValueError, json.JSONDecodeError):
            return None
        return sequence if type(sequence) is int else None

    async def _deliver(
        self,
        channel_id: UUID,
        subscription: _LocalSubscription,
        message_json: str,
    ) -> None:
        """Check payload scope, current permission and sequence before live delivery.

        The broker routing key is not an authorization claim. A payload published
        under the wrong channel must never reach sockets admitted to that channel.
        Mutation revisions belong to a message's original sequence and cannot
        advance the creation cursor; reconnect reads durable message state.
        """
        payload = self._parse_live_payload(message_json)
        event_type = payload["type"]
        if event_type == "message_reaction_updated":
            await self._deliver_reaction(channel_id, subscription, payload, message_json)
            return
        try:
            event_channel_id = payload["channel_id"]
            message_channel_id = payload["message"]["channel_id"]
        except (KeyError, TypeError) as exc:
            raise LiveSequenceGapError("live event has no valid channel") from exc
        if event_channel_id != str(channel_id) or message_channel_id != str(channel_id):
            raise LiveSequenceGapError("live event channel does not match subscription")
        sequence = self._event_sequence(message_json)
        if sequence is None:
            raise LiveSequenceGapError("live event has no valid channel sequence")
        if not await self._check_channel_access(channel_id, subscription):
            return
        if event_type in {"message_updated", "message_deleted"}:
            event_model = (
                MessageUpdatedEvent if event_type == "message_updated" else MessageDeletedEvent
            )
            try:
                event_model.model_validate(payload)
            except ValueError as exc:
                raise LiveSequenceGapError("live mutation event is invalid") from exc
            await subscription.websocket.send_text(message_json)
            return
        if event_type != "message_created":
            raise LiveSequenceGapError("live event has an unsupported type")
        if subscription.last_sequence is not None and sequence <= subscription.last_sequence:
            return
        if subscription.last_sequence is not None and sequence != subscription.last_sequence + 1:
            raise LiveSequenceGapError(
                f"expected {subscription.last_sequence + 1}, received {sequence}"
            )
        await subscription.websocket.send_text(message_json)
        subscription.last_sequence = sequence

    @staticmethod
    def _parse_live_payload(message_json):
        """Reject malformed broker envelopes before choosing a delivery policy."""
        try:
            payload = json.loads(message_json)
            payload["type"]
        except (KeyError, TypeError, ValueError, json.JSONDecodeError) as exc:
            raise LiveSequenceGapError("live event has no valid type") from exc
        return payload

    async def _deliver_reaction(self, channel_id, subscription, payload, message_json) -> None:
        """Validate actor-state events without consuming the creation-sequence cursor.

        Current recipient access is required exactly as for text mutations. Older
        clients ignore this new type; supported clients order state by reaction
        revision and discard reactions once their message has been deleted.
        """
        try:
            event = ReactionUpdatedEvent.model_validate(payload)
        except ValueError as exc:
            raise LiveSequenceGapError("live reaction event is invalid") from exc
        if event.channel_id != channel_id:
            raise LiveSequenceGapError("live reaction event channel does not match")
        if await self._check_channel_access(channel_id, subscription):
            await subscription.websocket.send_text(message_json)

    async def close(self) -> None:
        """Stop listener tasks before the application closes adapter resources.

        Lifespan shutdown is the ownership boundary: tasks are cancelled and awaited,
        then the factory closes the adapter connection. Awaiting cancellation prevents
        listener finalizers from racing a connection that has already been destroyed.
        """
        if self.presence is not None:
            await self.presence.close()
        if self.calls is not None:
            await self.calls.close()
        if self.direct is not None:
            await self.direct.close()
        if self.settings is not None:
            await self.settings.close()
        if self.voice is not None:
            await self.voice.close()
        self._revoked_sockets.clear()
        if self.notification_feed is not None:
            await self.notification_feed.close()
        tasks = list(self._listener_tasks.values())
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        self._listener_tasks.clear()
        self._subscriptions.clear()
        self._channel_servers.clear()
        self._server_access_versions.clear()
        self._suspended_servers.clear()
        self._deleted_servers.clear()
        self._user_sockets.clear()
        self._session_sockets.clear()
        self._socket_identities.clear()
        self._socket_write_locks.clear()
