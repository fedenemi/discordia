"""Authorize Notifications invalidations and bind them to local socket deliveries.

The feed sits between the process-wide RabbitMQ consumer and Communications' existing
authenticated WebSockets. Gateway identity comes only from ``ConnectionManager``;
Servers is queried for current scope and channel access before any event reaches a
socket. Cached visibility pages are retained only to target channel-fence checks, never
as an authorization grant or unread snapshot.
"""

from __future__ import annotations

import asyncio
import json
import logging
from collections import defaultdict
from collections.abc import Callable, Iterable
from contextlib import suppress
from dataclasses import dataclass, field
from uuid import UUID, uuid4

from app.integrations.channel_access import (
    ChannelAccessUnavailable,
    ChannelAccessVerifier,
)
from app.integrations.schemas import ChannelVisibilityResponse
from app.modules.realtime.manager import ConnectionManager
from app.modules.realtime.notification_delivery import NotificationDelivery
from app.modules.realtime.notification_schemas import (
    extract_request_id,
    parse_notification_control,
    parse_unread_event,
)

# How long a scope whose visibility check failed waits before the check is retried.
_VISIBILITY_RETRY_SECONDS = 30.0
_MAX_VISIBILITY_REQUESTS = 8
_FEED_WRITE_SECONDS = 4.0

logger = logging.getLogger(__name__)


class _FeedWriteFailure(RuntimeError):
    """Signal that a control reply could not be written within the socket bound."""


@dataclass
class _SocketFeed:
    """Keep the authorization snapshot and request idempotency local to one socket."""

    user_id: UUID
    session_id: UUID
    delivery: NotificationDelivery | None = None
    visibility: dict[UUID, ChannelVisibilityResponse] = field(default_factory=dict)
    degraded_servers: set[UUID] = field(default_factory=set)
    requests: dict[str, tuple[str, dict[str, object] | None]] = field(default_factory=dict)


class NotificationFeed:
    """Own notification subscriptions independently from selected chat channels.

    A single admission/event lock makes the ready frame the barrier before controls
    caused by events concurrent with authorization. Each socket then owns a bounded
    :class:`NotificationDelivery`; the process consumer remains serial, while current
    visibility refresh groups sessions and limits provider concurrency to eight.

    Visibility is rechecked when Servers says it may have changed (a permission or
    navigation notice for that server), not on an interval. The only timer left
    retries a check that failed, so a scope blocked by a Servers outage recovers by
    itself; with every scope healthy the feed makes no periodic request.
    """

    def __init__(self, manager: ConnectionManager, access_verifier: ChannelAccessVerifier) -> None:
        self.manager = manager
        self.access_verifier = access_verifier
        self.consumer: object | None = None
        self._sockets: dict[object, _SocketFeed] = {}
        self._write_failed_sockets: set[object] = set()
        self._consumer_degraded_reasons: set[str] = set()
        self._lock = asyncio.Lock()
        self._visibility_semaphore = asyncio.Semaphore(_MAX_VISIBILITY_REQUESTS)
        self._latest_revision: dict[tuple[object, ...], int] = {}
        self._partial_delivery: dict[tuple[tuple[object, ...], int], set[object]] = {}
        self._refresh_task: asyncio.Task[None] | None = None
        self._degraded = asyncio.Event()
        self._closed = False
        self.manager.notification_feed = self

    async def start(self) -> None:
        """Start the retry of failed visibility checks after the process consumer is wired."""
        if self._closed or self._refresh_task is not None:
            return
        self._refresh_task = asyncio.create_task(self._retry_degraded_loop())

    async def close(self) -> None:
        """Stop refresh and delivery tasks before the factory closes shared resources."""
        self._closed = True
        task = self._refresh_task
        self._refresh_task = None
        if task is not None:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        deliveries = [state.delivery for state in self._sockets.values()]
        self._sockets.clear()
        self._write_failed_sockets.clear()
        self._partial_delivery.clear()
        for delivery in deliveries:
            if delivery is not None:
                await delivery.close()

    async def disconnect(self, socket: object) -> None:
        """Cancel one socket's notification workers before manager identity cleanup."""
        async with self._lock:
            state = self._sockets.pop(socket, None)
            self._write_failed_sockets.discard(socket)
            if state is not None and state.delivery is not None:
                await state.delivery.close()
            for completed in self._partial_delivery.values():
                completed.discard(socket)

    async def revoke_server(self, server_id: UUID) -> set[object]:
        """Remove a deleted server from every local notification subscription."""
        affected: set[object] = set()
        async with self._lock:
            for socket, state in self._sockets.items():
                delivery = state.delivery
                if delivery is None or server_id not in delivery.server_ids:
                    continue
                affected.add(socket)
                state.visibility.pop(server_id, None)
                state.degraded_servers.discard(server_id)
                await delivery.revoke(server_id)
                if not delivery.server_ids:
                    await delivery.close()
                    state.delivery = None
        return affected

    async def handle_control(self, socket: object, raw: bytes) -> bool:
        """Bound control writes and remove a socket whose reply transport stalls."""
        try:
            return await self._dispatch_control(socket, raw)
        except _FeedWriteFailure:
            await self._close_failed_socket(socket)
            return False

    async def _dispatch_control(self, socket: object, raw: bytes) -> bool:
        """Validate and dispatch one notification control from the authenticated socket.

        A syntactically valid request UUID permits a stable, safe ``bad_request``
        response. Malformed or uncorrelated controls have no trustworthy reply target,
        so the WebSocket is closed with policy code 1008 instead of inventing an
        envelope. Client-provided identity, credentials, and unread values are rejected
        by the strict schema before any state is touched.
        """
        try:
            control = parse_notification_control(raw, direction="client")
        except ValueError:
            request_id = extract_request_id(raw)
            if request_id is None:
                await socket.close(code=1008)
                return False
            await self._send_error(socket, request_id, "bad_request", retryable=False)
            return True
        kind = str(control["type"])
        if kind == "notification.ack.v1":
            return await self._handle_ack(socket, control)
        if kind == "notification.resync.v1":
            return await self._handle_resync(socket, control)
        async with self._lock:
            identity = self.manager.socket_identity(socket)
            if identity is None:
                await socket.close(code=1008)
                return False
            state = self._sockets.setdefault(
                socket,
                _SocketFeed(user_id=identity[0], session_id=identity[1]),
            )
            request_id = str(control["request_id"])
            signature = json.dumps(control, sort_keys=True, separators=(",", ":"))
            previous = state.requests.get(request_id)
            if previous is not None and previous[0] != signature:
                await self._send_error(socket, request_id, "bad_request", retryable=False)
                return True
            if kind == "notification.unsubscribe.v1":
                return await self._handle_unsubscribe(socket, state, control, signature, previous)
            return await self._handle_subscribe(socket, state, control, signature, request_id)

    async def _write_control(self, socket: object, frame: dict[str, object]) -> None:
        """Write one feed reply within the shared four-second slow-client deadline."""
        try:
            async with asyncio.timeout(_FEED_WRITE_SECONDS):
                await self.manager.send_json(socket, frame)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            self._write_failed_sockets.add(socket)
            raise _FeedWriteFailure("notification control write failed") from exc

    async def _close_failed_socket(self, socket: object) -> None:
        """Retire a failed socket from authorization and event delivery indexes."""
        with suppress(Exception):
            await socket.close(code=1013)
        await self.disconnect(socket)

    def set_consumer_degraded(self, reason: str, degraded: bool) -> None:
        """Expose registration backlog and retry failures in every active heartbeat."""
        if degraded:
            self._consumer_degraded_reasons.add(reason)
        else:
            self._consumer_degraded_reasons.discard(reason)
        for state in self._sockets.values():
            if state.delivery is not None:
                state.delivery.set_degraded(reason, degraded)

    async def _handle_ack(self, socket: object, control: dict[str, object]) -> bool:
        """Apply a receipt only to the current socket subscription and issued counters."""
        state = self._sockets.get(socket)
        if state is None or state.delivery is None:
            await socket.close(code=1008)
            return False
        try:
            await state.delivery.ack(control)
        except ValueError:
            await socket.close(code=1008)
            return False
        return True

    async def _handle_resync(self, socket: object, control: dict[str, object]) -> bool:
        """Turn a client-detected gap into bounded recovery for active requested scopes."""
        state = self._sockets.get(socket)
        if (
            state is None
            or state.delivery is None
            or str(control["subscription_id"]) != str(state.delivery.subscription_id)
        ):
            await socket.close(code=1008)
            return False
        server_ids = (
            None
            if control.get("all") is True
            else {UUID(str(value)) for value in control["server_ids"]}
        )
        await state.delivery.recover(server_ids, reason="source_gap")
        return True

    async def _handle_subscribe(
        self,
        socket: object,
        state: _SocketFeed,
        control: dict[str, object],
        signature: str,
        request_id: str,
    ) -> bool:
        """Reauthorize a page completely before adding any requested scope."""
        pages = await self._requested_visibility(socket, state, control, request_id)
        if pages is None:
            return True
        requested = [UUID(str(value)) for value in control["server_ids"]]
        allowed = [server for server in requested if pages[server] is not None]
        denied = [server for server in requested if pages[server] is None]
        if allowed:
            await self._admit_scopes(socket, state, control, request_id, allowed, pages)
        await self._report_denied_scopes(socket, state, request_id, denied)
        state.requests[request_id] = (signature, None)
        return True

    async def _requested_visibility(
        self,
        socket: object,
        state: _SocketFeed,
        control: dict[str, object],
        request_id: str,
    ) -> dict[UUID, ChannelVisibilityResponse | None] | None:
        """Check feed readiness, the aggregate scope cap, and fresh Servers pages."""
        consumer = self.consumer
        try:
            ready = consumer is not None and await consumer.is_ready()
        except Exception:
            ready = False
        if not ready:
            await self._send_error(socket, request_id, "feed_unavailable", retryable=True)
            return None
        requested = [UUID(str(value)) for value in control["server_ids"]]
        active = state.delivery.server_ids if state.delivery is not None else set()
        if len(active | set(requested)) > 500:
            await self._send_error(socket, request_id, "scope_limit", retryable=False)
            return None
        try:
            return await self._authorize_page(state.user_id, requested)
        except ChannelAccessUnavailable:
            await self._send_error(socket, request_id, "provider_unavailable", retryable=True)
            return None

    async def _admit_scopes(
        self,
        socket: object,
        state: _SocketFeed,
        control: dict[str, object],
        request_id: str,
        allowed: list[UUID],
        pages: dict[UUID, ChannelVisibilityResponse | None],
    ) -> None:
        """Record current scope evidence and send readiness before event delivery."""
        if state.delivery is None:
            state.delivery = NotificationDelivery(
                socket,
                uuid4(),
                set(allowed),
                write_lock=self.manager.write_lock_for(socket),
            )
        for server in allowed:
            state.delivery.add_scope(server)
            page = pages[server]
            if page is not None:
                state.visibility[server] = page
                state.degraded_servers.discard(server)
        state.delivery.set_degraded("provider_unavailable", bool(state.degraded_servers))
        for reason in self._consumer_degraded_reasons:
            state.delivery.set_degraded(reason, True)
        ready = {
            "type": "notification.ready.v1",
            "request_id": request_id,
            "subscription_id": str(state.delivery.subscription_id),
            "generation": control["generation"],
            "server_ids": [str(server) for server in allowed],
        }
        await self._write_control(socket, ready)
        await state.delivery.start()

    async def _report_denied_scopes(
        self, socket: object, state: _SocketFeed, request_id: str, denied: list[UUID]
    ) -> None:
        """Revoke any formerly active denied scope and report each requested denial."""
        for server in denied:
            if state.delivery is not None and server in state.delivery.server_ids:
                await state.delivery.revoke(server)
                state.visibility.pop(server, None)
            await self._send_error(
                socket,
                request_id,
                "invalid_scope",
                retryable=False,
                server_id=server,
            )

    async def _handle_unsubscribe(
        self,
        socket: object,
        state: _SocketFeed,
        control: dict[str, object],
        signature: str,
        previous: tuple[str, dict[str, object] | None] | None,
    ) -> bool:
        """Remove only notification scopes named by this idempotent client page."""
        if previous is not None and previous[1] is not None:
            await self._write_control(socket, previous[1])
            return True
        server_ids = [UUID(str(value)) for value in control["server_ids"]]
        subscription_id = (
            str(state.delivery.subscription_id) if state.delivery is not None else str(uuid4())
        )
        for server in server_ids:
            state.visibility.pop(server, None)
            if state.delivery is not None:
                state.delivery.drop_scope(server)
        response: dict[str, object] = {
            "type": "notification.unsubscribed.v1",
            "request_id": str(control["request_id"]),
            "subscription_id": subscription_id,
            "generation": control["generation"],
            "server_ids": [str(server) for server in server_ids],
        }
        await self._write_control(socket, response)
        state.requests[str(control["request_id"])] = (signature, response)
        if state.delivery is not None and not state.delivery.server_ids:
            await state.delivery.close()
            state.delivery = None
        return True

    async def _authorize_page(
        self, user_id: UUID, server_ids: list[UUID]
    ) -> dict[UUID, ChannelVisibilityResponse | None]:
        """Query requested server pages with the process-wide eight-call concurrency cap."""

        async def authorize(server_id: UUID) -> tuple[UUID, ChannelVisibilityResponse | None]:
            async with self._visibility_semaphore:
                if await self.manager.server_is_deleted(server_id):
                    return server_id, None
                return server_id, await self.access_verifier.get_server_visibility(
                    user_id, server_id
                )

        pairs = await asyncio.gather(*(authorize(server) for server in server_ids))
        return dict(pairs)

    async def _send_error(
        self,
        socket: object,
        request_id: str,
        code: str,
        *,
        retryable: bool,
        server_id: UUID | None = None,
    ) -> None:
        """Send only the closed protocol error fields, never provider response detail."""
        frame: dict[str, object] = {
            "type": "notification.error.v1",
            "request_id": request_id,
            "code": code,
            "retryable": retryable,
        }
        if code == "invalid_scope" and server_id is not None:
            frame["server_id"] = str(server_id)
        await self._write_control(socket, frame)

    @staticmethod
    def _event_revision_key(payload: dict[str, object]) -> tuple[object, ...]:
        """Keep source revision ordering scoped to its full logical incarnation key."""
        return (
            payload["change"],
            payload["server_id"],
            payload.get("channel_id"),
            payload.get("recipient_user_id"),
            payload.get("membership_id"),
            payload["scope_epoch"],
        )

    async def handle_event(self, event: dict[str, object]) -> None:
        """Apply revision deduplication, current authorization, then generic invalidation.

        A failed local registration does not advance the revision high-water. Successful
        recipients are remembered for that exact publication so a retry resumes at the
        first unfinished socket instead of duplicating an already-registered control.
        Denied activity never emits a gap signal, while a provider timeout becomes a
        generic degraded recovery rather than a false membership revocation. Ordinary
        activity for a degraded scope remains withheld until visibility refresh confirms
        current access and queues the required snapshot invalidation or scope revocation.
        """
        raw = json.dumps(event, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
        parsed = parse_unread_event(raw, routing_key=str(event.get("type", "")))
        payload = parsed["payload"]
        assert isinstance(payload, dict)
        key = self._event_revision_key(payload)
        revision = int(str(payload["scope_revision"]))
        async with self._lock:
            previous = self._latest_revision.get(key)
            if previous is not None and revision <= previous:
                return
            partial_key = (key, revision)
            completed = self._partial_delivery.setdefault(partial_key, set())
            gap = previous is not None and revision > previous + 1
            await self._dispatch_event(parsed, completed, "source_gap" if gap else None)
            self._latest_revision[key] = revision
            self._partial_delivery.pop(partial_key, None)

    async def _candidate_groups(
        self, payload: dict[str, object]
    ) -> list[tuple[tuple[UUID, UUID], list[tuple[object, _SocketFeed]]]]:
        """Group eligible local sessions by trusted user/server before one authority call."""
        server_id = UUID(str(payload["server_id"]))
        recipient = (
            UUID(str(payload["recipient_user_id"])) if "recipient_user_id" in payload else None
        )
        channel_id = UUID(str(payload["channel_id"])) if "channel_id" in payload else None
        change = str(payload["change"])
        groups: defaultdict[tuple[UUID, UUID], list[tuple[object, _SocketFeed]]] = defaultdict(list)
        for socket, state in self._sockets.items():
            if socket in self._write_failed_sockets:
                continue
            delivery = state.delivery
            if delivery is None or server_id not in delivery.server_ids:
                continue
            if recipient is not None and state.user_id != recipient:
                continue
            if change == "channel_fenced":
                page = state.visibility.get(server_id)
                if page is None or channel_id not in page.text_channel_ids:
                    continue
            groups[(state.user_id, server_id)].append((socket, state))
        return list(groups.items())

    async def _dispatch_event(
        self,
        event: dict[str, object],
        completed: set[object] | None,
        recovery_reason: str | None,
    ) -> None:
        """Dispatch each authenticated user/server group through current authorization.

        The group operation preserves per-socket completion across local retries, so a
        later recipient failure does not repeat controls already accepted by others.
        """
        payload = event["payload"]
        assert isinstance(payload, dict)
        server_id = UUID(str(payload["server_id"]))
        for _, sessions in await self._candidate_groups(payload):
            await self._dispatch_user_server_group(
                sessions, payload, server_id, completed, recovery_reason
            )

    async def _dispatch_user_server_group(
        self,
        sessions: list[tuple[object, _SocketFeed]],
        payload: dict[str, object],
        server_id: UUID,
        completed: set[object] | None,
        recovery_reason: str | None,
    ) -> None:
        """Authorize a user/server group while preserving per-recipient retry progress.

        Unavailable access degrades scopes; denied or stale events produce no control.
        """
        pending = sessions
        if completed is not None and recovery_reason is None:
            pending = [item for item in sessions if item[0] not in completed]
        if completed is not None:
            completed.update(
                socket for socket, state in pending if server_id in state.degraded_servers
            )
        pending = [item for item in pending if server_id not in item[1].degraded_servers]
        if not pending:
            return
        try:
            outcome = await self._authorize_event(pending[0][1], payload)
        except ChannelAccessUnavailable:
            for socket, state in pending:
                await self._degrade_scope(state, server_id)
                if completed is not None:
                    completed.add(socket)
            return
        if outcome == "revoked":
            for socket, state in pending:
                if state.delivery is not None:
                    await state.delivery.revoke(server_id)
                state.visibility.pop(server_id, None)
                if completed is not None:
                    completed.add(socket)
        elif outcome == "allowed":
            for socket, state in pending:
                delivery = state.delivery
                if delivery is None:
                    continue
                if recovery_reason is None:
                    await delivery.invalidate(server_id)
                else:
                    await delivery.recover({server_id}, reason=recovery_reason)
                if completed is not None:
                    completed.add(socket)
        elif completed is not None:
            completed.update(socket for socket, _ in pending)

    async def _authorize_event(self, state: _SocketFeed, payload: dict[str, object]) -> str:
        """Use current Servers decisions to gate a generic signal for this user.

        An incoming Notifications event is only a candidate; it grants no access and
        contains no unread snapshot. Activity and read changes require a current channel
        decision, with read membership matching the event incarnation. Membership and
        fence changes use a current visibility page to distinguish stale incarnations,
        confirmed scope loss, and a fence for a channel that remains visible. The page
        is retained only to target later fence checks. Provider unavailability
        propagates so dispatch degrades the scope and requests recovery instead of
        misreporting a timeout as a denial.
        """
        change = str(payload["change"])
        server_id = UUID(str(payload["server_id"]))
        event_membership = (
            UUID(str(payload["membership_id"])) if "membership_id" in payload else None
        )
        if change in {"channel_activity", "channel_read"}:
            decision = await self.access_verifier.get_channel_decision(
                state.user_id,
                UUID(str(payload["channel_id"])),
                server_id=server_id,
            )
            if decision is None:
                return "denied"
            if change == "channel_read" and decision.membership_id != event_membership:
                return "stale"
            return "allowed"
        page = await self.access_verifier.get_server_visibility(state.user_id, server_id)
        old_page = state.visibility.get(server_id)
        if page is None:
            if change == "channel_fenced" or (
                old_page is not None and old_page.membership_id == event_membership
            ):
                return "revoked"
            return "stale"
        if event_membership is not None and page.membership_id != event_membership:
            return "stale"
        state.visibility[server_id] = page
        if change == "channel_fenced" and UUID(str(payload["channel_id"])) in page.text_channel_ids:
            return "stale"
        return "allowed"

    async def _degrade_scope(self, state: _SocketFeed, server_id: UUID) -> None:
        """Keep cached scope evidence out of delivery until a fresh visibility page arrives."""
        if state.delivery is None:
            return
        state.degraded_servers.add(server_id)
        self._degraded.set()
        state.delivery.set_degraded("provider_unavailable", True)
        await state.delivery.recover({server_id}, reason="provider_unavailable")

    async def handle_checkpoint(self, event: dict[str, object]) -> None:
        """Forward a source checkpoint to active socket deliveries without fake cursors."""
        raw = json.dumps(event, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
        parsed = parse_unread_event(raw, routing_key=str(event.get("type", "")))
        async with self._lock:
            for state in list(self._sockets.values()):
                if state.delivery is not None:
                    await state.delivery.checkpoint(parsed)

    async def recover(self, event: dict[str, object] | None, *, reason: str) -> None:
        """Register terminal consumer recovery without waiting for client snapshots.

        A schema-valid poison event is reauthorized and scoped just like an ordinary
        change, but its control requires a snapshot instead of another invalidation.
        An unattributable event contains no trustworthy scope, so each local socket
        receives a generic all-scope recovery control.
        """
        if event is not None:
            raw = json.dumps(event, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
            parsed = parse_unread_event(raw, routing_key=str(event.get("type", "")))
            payload = parsed["payload"]
            assert isinstance(payload, dict)
            key = self._event_revision_key(payload)
            revision = int(str(payload["scope_revision"]))
            async with self._lock:
                await self._dispatch_event(parsed, None, reason)
                self._latest_revision[key] = max(revision, self._latest_revision.get(key, 0))
                self._partial_delivery.pop((key, revision), None)
            return
        async with self._lock:
            for state in self._sockets.values():
                if state.delivery is not None:
                    await state.delivery.recover(None, reason=reason)

    async def queue_reset(self) -> None:
        """Close participating sockets when their exclusive process queue is lost."""
        first_error: Exception | None = None
        for socket in list(self._sockets):
            try:
                await socket.close(code=1012)
            except Exception as exc:
                first_error = first_error or exc
            try:
                await self.manager.disconnect(socket)
            except Exception as exc:
                first_error = first_error or exc
        if first_error is not None:
            raise first_error

    async def refresh_servers(
        self, server_ids: Iterable[UUID], user_id: UUID | None = None
    ) -> None:
        """Recheck visibility for local subscriptions of these servers, now.

        Called when Servers announces that access in a server may have changed: a
        permission notice (one user) or a navigation notice (every member). The
        notice is only a cue; each affected scope asks Servers for its current page,
        so a duplicate or late notice cannot restore access that was withdrawn.
        """
        wanted = set(server_ids)
        await self._refresh_visibility(
            lambda owner, server_id, _state: (
                server_id in wanted and (user_id is None or owner == user_id)
            )
        )

    async def _retry_degraded_loop(self) -> None:
        """Retry failed visibility checks; sleep with no work while every scope is healthy.

        A scope is degraded when Servers could not answer for it, and it stays blocked
        until a fresh page arrives. No event announces that Servers is reachable again,
        so this is the one place a delay is the trigger: after a failure, wait, then
        ask again for the degraded scopes only.
        """
        while not self._closed:
            await self._degraded.wait()
            await asyncio.sleep(_VISIBILITY_RETRY_SECONDS)
            if self._closed:
                return
            # Cleared before the read: a scope that fails again sets it for the next round.
            self._degraded.clear()
            try:
                await self._refresh_visibility(
                    lambda _owner, server_id, state: server_id in state.degraded_servers
                )
            except Exception as error:
                self._degraded.set()
                logger.warning("Unread visibility retry failed: %s", type(error).__name__)

    async def _refresh_visibility(
        self, selected: Callable[[UUID, UUID, _SocketFeed], bool]
    ) -> None:
        """Refresh the selected scopes with at most eight concurrent Servers requests."""
        async with self._lock:
            groups = self._visibility_groups(selected)
        if not groups:
            return

        async def fetch(
            key: tuple[UUID, UUID],
            sessions: list[tuple[object, _SocketFeed]],
        ):
            async with self._visibility_semaphore:
                try:
                    page = await self.access_verifier.get_server_visibility(*key)
                    return key, sessions, page, None
                except ChannelAccessUnavailable as exc:
                    return key, sessions, None, exc

        results = await asyncio.gather(*(fetch(key, sessions) for key, sessions in groups.items()))
        async with self._lock:
            for key, sessions, page, failure in results:
                await self._apply_visibility_result(key[1], sessions, page, failure)

    def _visibility_groups(
        self, selected: Callable[[UUID, UUID, _SocketFeed], bool]
    ) -> dict[tuple[UUID, UUID], list[tuple[object, _SocketFeed]]]:
        """Group selected socket scopes so repeated sessions share one current-page call."""
        groups: defaultdict[tuple[UUID, UUID], list[tuple[object, _SocketFeed]]] = defaultdict(list)
        for socket, state in self._sockets.items():
            if state.delivery is None or socket in self._write_failed_sockets:
                continue
            for server_id in state.delivery.server_ids:
                if selected(state.user_id, server_id, state):
                    groups[(state.user_id, server_id)].append((socket, state))
        return dict(groups)

    async def _apply_visibility_result(
        self,
        server_id: UUID,
        sessions: list[tuple[object, _SocketFeed]],
        page: ChannelVisibilityResponse | None,
        failure: ChannelAccessUnavailable | None,
    ) -> None:
        """Resolve degraded scopes using a current page, confirmed loss, or timeout.

        A fresh allowed page clears the authorization barrier and emits an invalidation
        so the client takes a new snapshot. A confirmed loss revokes the scope, while a
        timeout leaves the scope degraded and blocks activity until a later refresh.
        """
        for socket, state in sessions:
            if (
                self._sockets.get(socket) is not state
                or state.delivery is None
                or socket in self._write_failed_sockets
            ):
                continue
            if failure is not None:
                await self._degrade_scope(state, server_id)
            elif page is None:
                await state.delivery.revoke(server_id)
                state.visibility.pop(server_id, None)
                state.degraded_servers.discard(server_id)
                state.delivery.set_degraded(
                    "provider_unavailable",
                    any(server in state.degraded_servers for server in state.delivery.server_ids),
                )
            else:
                old_page = state.visibility.get(server_id)
                was_degraded = server_id in state.degraded_servers
                state.visibility[server_id] = page
                state.degraded_servers.discard(server_id)
                state.delivery.set_degraded("provider_unavailable", bool(state.degraded_servers))
                if old_page != page or was_degraded:
                    await state.delivery.invalidate(server_id)
