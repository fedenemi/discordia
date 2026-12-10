"""Own RabbitMQ transport for durable events and access-revocation consumption.

The durable event publisher and revocation consumer use independent connections even
though they share broker configuration. Publishing carries already-serialized domain
events from the MongoDB outbox; consuming applies versioned Users and Servers events to
process-local sockets. Neither path owns message history or channel authorization.
"""

import asyncio
import json
import logging
from contextlib import suppress
from typing import Protocol
from uuid import UUID

import aio_pika
from aio_pika.abc import AbstractExchange, AbstractRobustChannel, AbstractRobustConnection

from app.core.config import RabbitMQSettings
from app.core.request_context import correlated
from app.integrations.activity_preferences import PreferenceChangedEvent
from app.integrations.schemas import (
    PermissionsChangedEventEnvelope,
    PermissionsChangedPayload,
    ServerAccessChangedEventEnvelope,
    SettingsChangedEventEnvelope,
)
from app.modules.messages.exceptions import (
    ChannelDeletionContractError,
    ServerDeletionContractError,
)
from app.modules.messages.schemas import (
    ChannelDeletedEventEnvelope,
    ServerDeletedEventEnvelope,
)

logger = logging.getLogger(__name__)
_REVOCATION_ROUTES = (
    "servers.membership_changed.v1",
    "users.session_revoked.v1",
    "users.activity_preference_changed.v1",
    "servers.channel_deleted.v1",
    "servers.server_deleted.v1",
    "servers.permissions_changed.v1",
    "servers.access_changed.v1",
    "servers.settings_changed.v1",
)


def _unique_event_object(pairs: list[tuple[str, object]]) -> dict[str, object]:
    """Reject contradictory duplicate fields before parsing security-sensitive events."""
    result: dict[str, object] = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate event field")
        result[key] = value
    return result


class EventPublisher(Protocol):
    """Publish an owning module's serialized durable event at the broker boundary.

    Callers retain the outbox row until this operation confirms. Implementations must
    surface ambiguous outcomes so stable event identifiers and idempotent consumers can
    make at-least-once retry safe.
    """

    async def publish(
        self, exchange_name: str, routing_key: str, body: bytes, *, mandatory: bool = False
    ) -> None:
        """Publish raw event payload bytes to the target exchange with a routing key."""
        ...

    async def close(self) -> None:
        """Release underlying broker connections and channels."""
        ...


class RabbitMQEventPublisher:
    """Publish durable outbox events over a reusable confirmed broker channel.

    The adapter declares only the requested durable topic exchange and marks events
    persistent. It does not delete or mutate MongoDB outbox state; confirmation is
    returned to the outbox worker, which owns retry and terminal decisions.
    """

    def __init__(self, settings: RabbitMQSettings) -> None:
        self._settings = settings
        self._connection: AbstractRobustConnection | None = None
        self._channel: AbstractRobustChannel | None = None
        self._exchanges: dict[str, AbstractExchange] = {}

    async def connect(self) -> None:
        """Create or replace this publisher's process-owned connection and channel.

        Exchange handles are cleared whenever a new channel is created because AMQP
        objects belong to the channel that declared them and cannot safely be reused
        after reconnect.
        """
        if self._connection is None or self._connection.is_closed:
            self._connection = await aio_pika.connect_robust(
                host=self._settings.host,
                port=self._settings.port,
                login=self._settings.user,
                password=self._settings.password.get_secret_value(),
                virtualhost=self._settings.virtual_host,
                ssl=self._settings.tls,
                timeout=self._settings.connection_timeout_seconds,
            )
            self._channel = await self._connection.channel()
            self._exchanges.clear()

    async def publish(
        self, exchange_name: str, routing_key: str, body: bytes, *, mandatory: bool = False
    ) -> None:
        """Publish raw event payload bytes to the target exchange with a routing key.

        Declares the topic exchange idempotently as durable before publishing.
        When mandatory is True, ensures the broker routes the event to at least one queue.
        """
        await self.connect()
        if self._channel is None or self._channel.is_closed:
            raise RuntimeError("RabbitMQ channel is not available")

        exchange = self._exchanges.get(exchange_name)
        if exchange is None:
            exchange = await self._channel.declare_exchange(
                name=exchange_name,
                type=aio_pika.ExchangeType.TOPIC,
                durable=True,
            )
            self._exchanges[exchange_name] = exchange

        message = aio_pika.Message(
            body=body,
            content_type="application/json",
            delivery_mode=aio_pika.DeliveryMode.PERSISTENT,
        )
        await exchange.publish(message, routing_key=routing_key, mandatory=mandatory)

    async def close(self) -> None:
        """Release publication resources after the outbox worker has stopped.

        Lifespan ordering prevents new work during teardown. Clearing cached exchanges
        ensures no later accidental call sees handles tied to a closed channel.
        """
        if self._channel is not None and not self._channel.is_closed:
            await self._channel.close()
            self._channel = None
        if self._connection is not None and not self._connection.is_closed:
            await self._connection.close()
            self._connection = None
        self._exchanges.clear()


class MemoryEventPublisher:
    """Record publications without claiming external broker guarantees.

    This implementation helps isolated tests inspect exchange, route, and body, but it
    does not model confirms, durability, competing failures, or cross-process delivery.
    """

    def __init__(self) -> None:
        self.published_events: list[tuple[str, str, bytes]] = []

    async def publish(
        self, exchange_name: str, routing_key: str, body: bytes, *, mandatory: bool = False
    ) -> None:
        """Record published event envelope in memory."""
        self.published_events.append((exchange_name, routing_key, body))

    async def close(self) -> None:
        """Clean up in-memory publisher resources."""
        self.published_events.clear()


class RevocationHandler(Protocol):
    """Apply access-loss events to process-owned authenticated resources.

    The consumer validates the external event; the handler owns local enforcement.
    Failures must remain visible so the consumer can requeue a valid revocation rather
    than acknowledge access removal that was not fully applied.
    """

    async def handle_membership_revocation(self, user_id: UUID) -> None:
        """Evict every local session after user-wide membership loss."""
        ...

    async def handle_session_revocation(self, user_id: UUID, session_id: UUID) -> None:
        """Evict only resources authenticated by the revoked session."""
        ...

    async def handle_channel_deletion(
        self, channel_id: UUID, server_id: UUID, deletion_event_id: UUID
    ) -> None:
        """Evict every local channel subscription after channel deletion."""
        ...

    async def handle_server_deletion(self, server_id: UUID, deletion_event_id: UUID) -> None:
        """Withdraw every process-owned resource scoped to a deleted server."""
        ...

    async def handle_permissions_changed(self, user_id: UUID, server_id: UUID) -> None:
        """Requery current voice permission after a Servers invalidation."""
        ...

    async def handle_navigation_changed(self, server_id: UUID, access_version: int) -> None:
        """Invalidate local navigation watches without providing permission authority."""
        ...

    async def handle_settings_changed(self, server_id: UUID, settings_version: int) -> None:
        """Revalidate local settings subscribers before forwarding a revision hint."""
        ...

    def settings_consumer_bound(self, bound: bool) -> None:
        """Gate new settings admission immediately when the consumer loses its binding."""
        ...

    async def handle_settings_queue_loss(self) -> None:
        """Close settings sockets so recovery establishes new authorized baselines."""
        ...

    async def handle_server_access_changed(
        self, server_id: UUID, *, suspended: bool, access_version: int
    ) -> None:
        """Evict server-scoped sessions after a Servers suspension decision."""
        ...


class RabbitMQRevocationConsumer:
    """Turn durable identity, permission, and server events into local enforcement.

    Each Communications process owns a uniquely named durable queue because every
    process may own a socket for the affected identity. The queue retains revocations
    across a temporary consumer disconnect; sharing its name between processes would
    load-balance events and violate broadcast enforcement. Permission changes requery
    current voice permission; server access changes evict scoped state. New resource
    admissions are rejected independently through current Servers checks.
    """

    def __init__(
        self,
        settings: RabbitMQSettings,
        handler: RevocationHandler,
        connection: AbstractRobustConnection | None = None,
    ) -> None:
        self._settings = settings
        self._handler = handler
        self._connection = connection
        self._channel: AbstractRobustChannel | None = None
        self._consumer_tag: str | None = None

        self._probe_channel: AbstractRobustChannel | None = None
        self._monitor_task: asyncio.Task[None] | None = None
        self._loss_task: asyncio.Task[None] | None = None
        self._stopped = True
        self._bound = False
        self._probe_lock = asyncio.Lock()

    async def start(self) -> None:
        """Create this process's revocation queue and begin broker callbacks.

        The durable queue name is the stable identity of this Communications process.
        Binding every versioned routing key ensures events published during a temporary
        disconnect remain available after reconnect. Distinct process queue names make
        this broadcast enforcement rather than competing-worker load balancing.
        """
        self._stopped = False
        await self._open_consumer()
        self._bound = True
        self._handler.settings_consumer_bound(True)
        self._monitor_task = asyncio.create_task(self._monitor_queue())

    async def _open_consumer(self) -> None:
        """Recreate this instance's durable bindings without replacing its queue identity."""
        if self._connection is None or self._connection.is_closed:
            self._connection = await aio_pika.connect_robust(
                host=self._settings.host,
                port=self._settings.port,
                login=self._settings.user,
                password=self._settings.password.get_secret_value(),
                virtualhost=self._settings.virtual_host,
                ssl=self._settings.tls,
                timeout=self._settings.connection_timeout_seconds,
                client_properties={
                    "connection_name": (
                        "discordia-communications-revocations:"
                        f"{self._settings.revocation_queue_name}"
                    )
                },
            )

        self._channel = await self._connection.channel()
        exchange = await self._channel.declare_exchange(
            name=self._settings.events_exchange,
            type=aio_pika.ExchangeType.TOPIC,
            durable=True,
        )

        queue = await self._channel.declare_queue(
            name=self._settings.revocation_queue_name,
            durable=True,
            exclusive=False,
            auto_delete=False,
        )
        for routing_key in _REVOCATION_ROUTES:
            await queue.bind(exchange, routing_key=routing_key)

        await self._channel.declare_queue(
            name=f"{self._settings.events_queue_name}.failed",
            durable=True,
            exclusive=False,
            auto_delete=False,
        )

        self._consumer_tag = await queue.consume(self._on_message)
        self._probe_channel = await self._connection.channel(publisher_confirms=False)
        self._connection.reconnect_callbacks.add(self._on_reconnect)
        self._connection.close_callbacks.add(self._on_reconnect)

    async def is_ready(self) -> bool:
        """Passively verify the real queue and consumer, not just cached connection state.

        A separate non-robust declaration avoids closing the delivery channel when
        the queue is missing. Queue loss fences settings synchronously; recovery
        closes old baselines before permitting new admissions.
        """
        if not self._locally_ready():
            self._schedule_loss()
            return False
        async with self._probe_lock:
            try:
                async with asyncio.timeout(self._settings.connection_timeout_seconds):
                    queue = await self._probe_channel.declare_queue(
                        self._settings.revocation_queue_name, passive=True, robust=False
                    )
                if queue.declaration_result.consumer_count < 1:
                    self._schedule_loss()
                    return False
            except Exception:
                self._schedule_loss()
                return False
        return self._locally_ready()

    def _locally_ready(self) -> bool:
        """Reject admissions as soon as a process-owned consumer resource is lost."""
        return (
            self._bound
            and not self._stopped
            and self._probe_channel is not None
            and not self._probe_channel.is_closed
            and self._connection is not None
            and not self._connection.is_closed
            and self._connection.connected.is_set()
            and self._channel is not None
            and not self._channel.is_closed
            and self._consumer_tag is not None
        )

    def _on_reconnect(self, *_connection: object) -> None:
        """Even a restored durable queue needs a fresh socket admission baseline."""
        self._schedule_loss()

    def _schedule_loss(self) -> None:
        """Fence admissions before asynchronous socket cleanup or broker recovery."""
        if self._stopped or self._loss_task is not None:
            return
        self._bound = False
        self._handler.settings_consumer_bound(False)
        self._loss_task = asyncio.create_task(self._handler.handle_settings_queue_loss())

    async def _monitor_queue(self) -> None:
        """Detect consumer cancellation and queue deletion without relying on health traffic.

        Recovery retains the durable queue name and never claims publisher catch-up.
        Backoff is bounded; cancellation exits before shared resources are closed.
        """
        delay = 0.5
        while not self._stopped:
            await asyncio.sleep(delay)
            if await self.is_ready():
                continue
            if self._loss_task is not None:
                results = await asyncio.gather(self._loss_task, return_exceptions=True)
                if isinstance(results[0], Exception):
                    logger.warning(
                        "Settings queue-loss cleanup failed: %s", type(results[0]).__name__
                    )
            try:
                await self._close_resources()
                await self._open_consumer()
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.warning("Revocation consumer recovery failed: %s", type(exc).__name__)
                delay = min(delay * 2, 16)
                continue
            self._loss_task = None
            self._bound = True
            self._handler.settings_consumer_bound(True)
            delay = 0.5

    async def _dispatch_server_event(self, routing_key: str, data: dict[str, object]) -> bool:
        """Validate and apply a typed Servers event outside identity extraction."""
        if routing_key == "servers.channel_deleted.v1":
            envelope = ChannelDeletedEventEnvelope.model_validate(data)
            await self._handler.handle_channel_deletion(
                envelope.payload.channel_id,
                envelope.payload.server_id,
                envelope.id,
            )
            return True
        if routing_key == "servers.server_deleted.v1":
            envelope = ServerDeletedEventEnvelope.model_validate(data)
            await self._handler.handle_server_deletion(envelope.payload.server_id, envelope.id)
            return True
        return False

    async def _apply_permissions_changed(self, event: PermissionsChangedEventEnvelope) -> None:
        """Preserve member-mute voice enforcement and refresh server-wide role consumers.

        Handler failures occur outside poison validation and therefore requeue the
        durable event. Neither payload variant conveys an effective access result.
        """
        if isinstance(event.payload, PermissionsChangedPayload):
            await self._handler.handle_permissions_changed(
                event.payload.user_id, event.payload.server_id
            )
        await self._handler.handle_navigation_changed(
            event.payload.server_id, event.payload.access_version
        )

    @staticmethod
    def _revocation_identity(
        routing_key: str, data: dict[str, object]
    ) -> tuple[UUID | None, UUID | None]:
        """Extract only identity revocations; irrelevant membership changes are no-ops."""
        payload = data.get("payload", {})
        if not isinstance(payload, dict):
            raise TypeError("event payload must be an object")
        if routing_key == "servers.membership_changed.v1":
            user_id_raw = payload.get("user_id") if payload.get("present") is False else None
            session_id_raw = None
        elif routing_key == "users.session_revoked.v1":
            user_id_raw = payload.get("user_id")
            session_id_raw = payload.get("session_id")
        else:
            return None, None
        if not isinstance(user_id_raw, str):
            if user_id_raw is None:
                return None, None
            raise TypeError("event user_id must be a string")
        if routing_key == "users.session_revoked.v1" and not isinstance(session_id_raw, str):
            raise TypeError("event session_id must be a string")
        return UUID(user_id_raw), UUID(session_id_raw) if session_id_raw else None

    @correlated
    async def _on_message(self, message: aio_pika.abc.AbstractIncomingMessage) -> None:
        """Validate one untrusted event and choose acknowledgement versus retry.

        Malformed envelopes are poison messages: they are logged without sensitive
        payload data and consumed to avoid an infinite loop. Once a valid event is
        obtained, handler failures escape ``message.process(requeue=True)`` so RabbitMQ
        rejects and redelivers it. This distinction prevents both poison-event storms
        and permanent survival of access after a transient eviction failure.
        """
        async with message.process(requeue=True):
            if message.routing_key == "users.activity_preference_changed.v1":
                try:
                    data = json.loads(message.body, object_pairs_hook=_unique_event_object)
                    event = PreferenceChangedEvent.model_validate(data)
                except (ValueError, TypeError, UnicodeDecodeError, RecursionError):
                    logger.warning("Discarding malformed activity preference event")
                    return
                await self._handler.handle_activity_preference_changed(
                    event.payload.user_id, int(event.payload.activity_preference_version)
                )
                return
            if message.routing_key == "servers.settings_changed.v1":
                await self._settings_message(message)
                return
            access_change: ServerAccessChangedEventEnvelope | None = None
            permission_change: PermissionsChangedEventEnvelope | None = None
            try:
                data = json.loads(message.body, object_pairs_hook=_unique_event_object)
                if not isinstance(data, dict):
                    raise TypeError("event envelope must be an object")
                routing_key = message.routing_key
                if routing_key == "servers.permissions_changed.v1":
                    permission_change = PermissionsChangedEventEnvelope.model_validate(data)
                    user_id = None
                    session_id = None
                elif routing_key == "servers.access_changed.v1":
                    access_change = ServerAccessChangedEventEnvelope.model_validate(data)
                    user_id = None
                    session_id = None
                else:
                    if await self._dispatch_server_event(routing_key, data):
                        return
                    user_id, session_id = self._revocation_identity(routing_key, data)
                    if user_id is None:
                        return
            except (ChannelDeletionContractError, ServerDeletionContractError) as exc:
                logger.error("Discarding contradictory revocation event: %s", type(exc).__name__)
                return
            except (json.JSONDecodeError, UnicodeDecodeError, TypeError, ValueError) as exc:
                logger.warning("Discarding malformed revocation event: %s", type(exc).__name__)
                return

            await self._apply_revocation(
                routing_key, permission_change, access_change, user_id, session_id
            )

    async def _settings_message(self, message: aio_pika.abc.AbstractIncomingMessage) -> None:
        """Separate poison validation from retryable delivery and retain safe failures.

        The existing domain-event failed queue receives only canonical envelope ID,
        fixed type and a closed failure code. It never receives the untrusted body.
        A failed failure-record publication also requeues the original durable event.
        """
        try:
            data = json.loads(message.body, object_pairs_hook=_unique_event_object)
            envelope = SettingsChangedEventEnvelope.model_validate(data)
        except (ValueError, TypeError, UnicodeDecodeError, RecursionError):
            await self._settings_poison(message.body)
            return
        try:
            await self._handler.handle_settings_changed(
                envelope.payload.server_id, int(envelope.payload.settings_version)
            )
        except Exception:
            # Reuse durable rejection/requeue; avoid a hot loop during provider loss.
            await asyncio.sleep(1)
            raise

    async def _settings_poison(self, body: bytes) -> None:
        """Store diagnostic identity only, with no raw payload or exception details."""
        metadata = {"type": "servers.settings_changed.v1", "failure_code": "invalid_event"}
        try:
            raw = json.loads(body, object_pairs_hook=_unique_event_object)
            event_id = raw.get("id") if isinstance(raw, dict) else None
            if isinstance(event_id, str) and str(UUID(event_id)) == event_id:
                metadata["id"] = event_id
        except (ValueError, TypeError, UnicodeDecodeError, RecursionError):
            pass
        if self._channel is None:
            raise RuntimeError("Settings failure recording unavailable")
        await self._channel.default_exchange.publish(
            aio_pika.Message(
                body=json.dumps(metadata).encode(),
                content_type="application/json",
                delivery_mode=aio_pika.DeliveryMode.PERSISTENT,
            ),
            routing_key=f"{self._settings.events_queue_name}.failed",
            timeout=5,
        )

    async def _apply_revocation(
        self,
        routing_key: str,
        permission_change: PermissionsChangedEventEnvelope | None,
        access_change: ServerAccessChangedEventEnvelope | None,
        user_id: UUID | None,
        session_id: UUID | None,
    ) -> None:
        """Apply validated events outside poison-data handling so failures requeue.

        Navigation refresh and existing suspension/session enforcement may fail
        transiently. Their exceptions must not be mistaken for malformed broker
        input, because acknowledging that input would lose a committed change.
        """
        if permission_change is not None:
            await self._apply_permissions_changed(permission_change)
            return
        if access_change is not None:
            # Keep handler execution outside the poison-message validation
            # block. Cleanup errors, including ValueError from an adapter,
            # must reject and requeue a valid suspension event.
            await self._handler.handle_server_access_changed(
                access_change.payload.server_id,
                suspended=access_change.payload.suspended,
                access_version=access_change.payload.access_version,
            )
            return

        # Handler failures are transient from the consumer's point of view. Let
        # them leave the process context so RabbitMQ rejects and requeues the
        # delivery instead of permanently losing a valid revocation.
        if routing_key == "users.session_revoked.v1":
            if session_id is None:
                raise RuntimeError("validated session revocation is missing session_id")
            await self._handler.handle_session_revocation(user_id, session_id)
        else:
            await self._handler.handle_membership_revocation(user_id)

    async def stop(self) -> None:
        """Close the consumer channel and its process-owned broker connection.

        Closing the consumer connection leaves its durable queue and unacknowledged
        events intact. A restarted instance with the same unique queue name resumes
        them; other instances retain independent durable queues and bindings.
        """
        self._stopped = True
        self._bound = False
        self._handler.settings_consumer_bound(False)
        await self._handler.handle_settings_queue_loss()
        if self._monitor_task is not None:
            self._monitor_task.cancel()
            await asyncio.gather(self._monitor_task, return_exceptions=True)
            self._monitor_task = None
        if self._loss_task is not None:
            await asyncio.gather(self._loss_task, return_exceptions=True)
            self._loss_task = None
        await self._close_resources()

    async def _close_resources(self) -> None:
        """Close delivery and probe resources while leaving durable queued events intact."""
        if self._probe_channel is not None and not self._probe_channel.is_closed:
            await self._probe_channel.close()
        self._probe_channel = None
        self._consumer_tag = None
        if self._channel is not None and not self._channel.is_closed:
            await self._channel.close()
            self._channel = None
        if self._connection is not None and not self._connection.is_closed:
            self._connection.reconnect_callbacks.remove(self._on_reconnect)
            self._connection.close_callbacks.remove(self._on_reconnect)
            await self._connection.close()
            self._connection = None


class MemoryRevocationConsumer:
    """Exercise local eviction without claiming broker delivery semantics.

    It is useful for isolated tests and broker-free startup, but it does not model
    fan-out to several processes, acknowledgement, poison handling, or redelivery.
    """

    def __init__(self, handler: RevocationHandler) -> None:
        self._handler = handler

    async def simulate_membership_revocation(self, user_id: UUID) -> None:
        """Simulate user-wide membership loss without an external broker."""
        await self._handler.handle_membership_revocation(user_id)

    async def simulate_session_revocation(self, user_id: UUID, session_id: UUID) -> None:
        """Simulate revocation of one authenticated session."""
        await self._handler.handle_session_revocation(user_id, session_id)

    async def simulate_channel_deletion(
        self, channel_id: UUID, server_id: UUID, deletion_event_id: UUID
    ) -> None:
        """Simulate channel deletion on local sockets."""
        await self._handler.handle_channel_deletion(channel_id, server_id, deletion_event_id)

    async def simulate_server_deletion(self, server_id: UUID, deletion_event_id: UUID) -> None:
        """Simulate server deletion on process-owned realtime resources."""
        await self._handler.handle_server_deletion(server_id, deletion_event_id)

    async def simulate_permissions_changed(self, user_id: UUID, server_id: UUID) -> None:
        """Simulate a valid invalidation without treating it as authorization."""
        await self._handler.handle_permissions_changed(user_id, server_id)

    async def simulate_server_access_changed(
        self, server_id: UUID, *, suspended: bool, access_version: int
    ) -> None:
        """Simulate a Servers suspension decision without an external broker."""
        await self._handler.handle_server_access_changed(
            server_id, suspended=suspended, access_version=access_version
        )

    async def start(self) -> None:
        """No-op start for memory consumer."""
        self._handler.settings_consumer_bound(True)

    async def stop(self) -> None:
        """No-op stop for memory consumer."""
        self._handler.settings_consumer_bound(False)

    async def is_ready(self) -> bool:
        """Always ready in memory mode."""
        return True


class EventConsumerHandler(Protocol):
    """Handle dispatched domain events consumed from the shared events queue."""

    async def handle_channel_deletion(self, envelope: ChannelDeletedEventEnvelope) -> None:
        """Process an authorized servers.channel_deleted.v1 request."""
        ...

    async def handle_server_deletion(self, envelope: ServerDeletedEventEnvelope) -> None:
        """Process an authorized servers.server_deleted.v1 request."""
        ...


class RabbitMQEventConsumer:
    """Consume durable cross-service domain events from a shared load-balanced work queue.

    Unlike broadcast revocation consumption, every Communications process shares the same
    durable queue name (by default `discordia.communications.events`), so RabbitMQ distributes
    domain events among active workers without duplicating persistent work.
    """

    def __init__(
        self,
        settings: RabbitMQSettings,
        handler: EventConsumerHandler,
        connection: AbstractRobustConnection | None = None,
    ) -> None:
        self._settings = settings
        self._handler = handler
        self._connection = connection
        self._channel: AbstractRobustChannel | None = None
        self._consumer_tag: str | None = None
        self._failed_queue_name = f"{settings.events_queue_name}.failed"

    async def start(self) -> None:
        """Create the shared durable events queue, dead-letter queue, and begin broker callbacks."""
        if self._connection is None or self._connection.is_closed:
            self._connection = await aio_pika.connect_robust(
                host=self._settings.host,
                port=self._settings.port,
                login=self._settings.user,
                password=self._settings.password.get_secret_value(),
                virtualhost=self._settings.virtual_host,
                ssl=self._settings.tls,
                timeout=self._settings.connection_timeout_seconds,
                client_properties={
                    "connection_name": (
                        f"discordia-communications-events:{self._settings.events_queue_name}"
                    )
                },
            )

        self._channel = await self._connection.channel()
        await self._channel.set_qos(prefetch_count=1)

        exchange = await self._channel.declare_exchange(
            name=self._settings.events_exchange,
            type=aio_pika.ExchangeType.TOPIC,
            durable=True,
        )

        queue = await self._channel.declare_queue(
            name=self._settings.events_queue_name,
            durable=True,
            exclusive=False,
            auto_delete=False,
        )
        await queue.bind(exchange, routing_key="servers.channel_deleted.v1")
        await queue.bind(exchange, routing_key="servers.server_deleted.v1")

        await self._channel.declare_queue(
            name=self._failed_queue_name,
            durable=True,
            exclusive=False,
            auto_delete=False,
        )

        self._consumer_tag = await queue.consume(self._on_message)

    async def is_ready(self) -> bool:
        """Probe whether this consumer is connected and actively consuming from the broker."""
        return (
            self._connection is not None
            and not self._connection.is_closed
            and self._connection.connected.is_set()
            and self._channel is not None
            and not self._channel.is_closed
            and self._consumer_tag is not None
        )

    async def _publish_to_failed_queue(
        self, message: aio_pika.abc.AbstractIncomingMessage, reason: str
    ) -> None:
        """Publish rejected messages to the durable .failed queue with persistent delivery."""
        if self._channel is None or self._channel.is_closed:
            raise RuntimeError("Cannot preserve failed message without open channel")

        headers = dict(message.headers or {})
        headers["x-rejection-reason"] = reason[:256]
        failed_msg = aio_pika.Message(
            body=message.body,
            content_type=message.content_type or "application/json",
            delivery_mode=aio_pika.DeliveryMode.PERSISTENT,
            headers=headers,
            correlation_id=message.correlation_id,
        )
        await self._channel.default_exchange.publish(
            failed_msg,
            routing_key=self._failed_queue_name,
            timeout=5.0,
        )

    async def _handle_deletion_message(
        self,
        message: aio_pika.abc.AbstractIncomingMessage,
        routing_key: str,
        raw_payload: dict[str, object],
    ) -> None:
        """Validate one deletion command and apply its retry or poison policy."""
        try:
            if routing_key == "servers.channel_deleted.v1":
                envelope = ChannelDeletedEventEnvelope.model_validate(raw_payload)
                operation = self._handler.handle_channel_deletion(envelope)
            else:
                envelope = ServerDeletedEventEnvelope.model_validate(raw_payload)
                operation = self._handler.handle_server_deletion(envelope)
        except Exception as exc:
            logger.warning("Invalid deletion envelope: %s", exc)
            await self._publish_to_failed_queue(message, f"Invalid schema: {exc}")
            await message.ack()
            return

        try:
            await asyncio.wait_for(operation, timeout=30.0)
            await message.ack()
        except (ChannelDeletionContractError, ServerDeletionContractError) as exc:
            logger.error("Contract contradiction during deletion: %s", exc)
            await self._publish_to_failed_queue(message, f"Contract contradiction: {exc}")
            await message.ack()
        except TimeoutError as exc:
            logger.warning("Deletion timed out after 30s; requeuing: %s", exc)
            await message.nack(requeue=True)
        except Exception as exc:
            logger.warning("Transient failure during deletion; requeuing: %s", exc)
            await asyncio.sleep(1.0)
            await message.nack(requeue=True)

    @correlated
    async def _on_message(self, message: aio_pika.abc.AbstractIncomingMessage) -> None:
        """Process one incoming domain event with explicit ACK / requeue / reject policy."""
        routing_key = message.routing_key
        try:
            try:
                raw_payload = json.loads(message.body)
                if not isinstance(raw_payload, dict):
                    raise TypeError("Envelope must be a JSON object")
            except (json.JSONDecodeError, UnicodeDecodeError, TypeError) as exc:
                logger.warning("Discarding malformed JSON to failed queue: %s", exc)
                await self._publish_to_failed_queue(message, f"Malformed JSON: {exc}")
                await message.ack()
                return

            event_type = raw_payload.get("type")
            if event_type != routing_key:
                logger.warning(
                    "Routing key mismatch: routing_key=%s, type=%s; routing to failed queue",
                    routing_key,
                    event_type,
                )
                await self._publish_to_failed_queue(
                    message, f"Routing key mismatch: {routing_key} vs {event_type}"
                )
                await message.ack()
                return

            if routing_key in {"servers.channel_deleted.v1", "servers.server_deleted.v1"}:
                await self._handle_deletion_message(message, routing_key, raw_payload)
            else:
                logger.warning("Unknown routing key %s; routing to failed queue", routing_key)
                await self._publish_to_failed_queue(message, f"Unknown event type: {routing_key}")
                await message.ack()

        except asyncio.CancelledError:
            with suppress(Exception):
                await message.nack(requeue=True)
            raise
        except Exception as exc:
            logger.error("Unhandled error processing message %s: %s", message.delivery_tag, exc)
            with suppress(Exception):
                await message.nack(requeue=True)

    async def stop(self) -> None:
        """Close the consumer channel and connection."""
        if self._channel is not None and not self._channel.is_closed:
            await self._channel.close()
            self._channel = None
        if self._connection is not None and not self._connection.is_closed:
            await self._connection.close()
            self._connection = None


class MemoryEventConsumer:
    """Exercise domain event processing in tests and broker-free mode."""

    def __init__(self, handler: EventConsumerHandler) -> None:
        self._handler = handler
        self._running = False

    async def simulate_channel_deleted(self, envelope: ChannelDeletedEventEnvelope) -> None:
        """Simulate delivery of a channel deletion event."""
        await self._handler.handle_channel_deletion(envelope)

    async def simulate_server_deleted(self, envelope: ServerDeletedEventEnvelope) -> None:
        """Simulate delivery of a server deletion event."""
        await self._handler.handle_server_deletion(envelope)

    async def start(self) -> None:
        self._running = True

    async def stop(self) -> None:
        self._running = False

    async def is_ready(self) -> bool:
        return self._running
