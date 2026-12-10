"""Distribute transient channel events between Communications processes via RabbitMQ.

Each active channel subscription owns an exclusive, auto-delete queue bound to a
direct exchange. RabbitMQ therefore copies a live event to every service process that
currently has local subscribers. Queues and messages are intentionally transient:
Text repairs delivery from MongoDB history; voice expires presence and rejoins.
Separate topic prefixes prevent voice signals from entering the text sequence stream.
"""

import asyncio
import logging
from collections.abc import AsyncIterator
from uuid import UUID

import aio_pika
from aio_pika.abc import (
    AbstractExchange,
    AbstractRobustChannel,
    AbstractRobustConnection,
    AbstractRobustQueue,
)

from app.core.config import RabbitMQSettings
from app.core.request_context import accepted_request_id, bind_request_id, current_request_id
from app.modules.realtime.adapter import FanoutPublishError, FanoutSubscriptionError

logger = logging.getLogger(__name__)


class RabbitMQFanoutAdapter:
    """Fan out live events through process-specific transient RabbitMQ queues.

    The adapter owns one robust process connection and one channel per active channel
    subscription. A queue is not durable because traffic is useful only to current
    sockets. Publication waits for a bounded broker confirmation. The caller owns
    recovery: text preserves its earlier
    persistence acknowledgement, while voice requires fresh admission and negotiation.
    """

    def __init__(self, settings: RabbitMQSettings, *, topic_prefix: str = "channel") -> None:
        self._settings = settings
        self._topic_prefix = topic_prefix
        self._connection: AbstractRobustConnection | None = None
        self._publish_exchange: AbstractExchange | None = None
        self._publish_channel: AbstractRobustChannel | None = None
        self._subscriptions: dict[UUID, tuple[AbstractRobustChannel, AbstractRobustQueue]] = {}

    async def start(self) -> None:
        """Establish the broker boundary before Communications becomes ready.

        Declaring the shared exchange here makes topology incompatibility a startup
        failure instead of accepting sockets that cannot receive cross-process events.
        Per-channel queues remain lazy because they exist only while local subscribers
        need them.
        """
        await self._connect()

    async def _connect(self) -> None:
        """Create or reuse the process-owned robust connection and publish channel.

        The publisher channel enables confirms so a successful call means the broker
        accepted the transient event. Subscriber channels are separate: closing a
        channel's queue must not interrupt publication or another channel listener.
        """
        if self._connection is not None and not self._connection.is_closed:
            return
        self._connection = await aio_pika.connect_robust(
            host=self._settings.host,
            port=self._settings.port,
            login=self._settings.user,
            password=self._settings.password.get_secret_value(),
            virtualhost=self._settings.virtual_host,
            ssl=self._settings.tls,
            timeout=self._settings.connection_timeout_seconds,
        )
        self._publish_channel = await self._connection.channel(publisher_confirms=True)
        self._publish_exchange = await self._publish_channel.declare_exchange(
            self._settings.fanout_exchange,
            type=aio_pika.ExchangeType.DIRECT,
            durable=True,
        )

    def _routing_key(self, channel_id: UUID) -> str:
        return f"{self._topic_prefix}.{channel_id}"

    async def publish(self, channel_id: UUID, message_json: str) -> None:
        """Publish a transient event with a bounded broker confirmation.

        The message is deliberately non-persistent. Any connection, confirmation or
        timeout failure becomes a safe error. Text callers recover from MongoDB;
        voice callers withdraw admission, expire remote presence and rejoin. The
        request id of the publishing request travels as the AMQP ``correlation_id``
        property, never inside the body.
        """
        try:
            async with asyncio.timeout(self._settings.fanout_publish_timeout_seconds):
                await self._connect()
                if self._publish_exchange is None:
                    raise RuntimeError("RabbitMQ fan-out exchange is unavailable")
                await self._publish_exchange.publish(
                    aio_pika.Message(
                        body=message_json.encode("utf-8"),
                        content_type="application/json",
                        delivery_mode=aio_pika.DeliveryMode.NOT_PERSISTENT,
                        correlation_id=current_request_id(),
                    ),
                    routing_key=self._routing_key(channel_id),
                    timeout=self._settings.fanout_publish_timeout_seconds,
                )
        except Exception as exc:
            raise FanoutPublishError("live channel delivery is unavailable") from exc

    async def subscribe(self, channel_id: UUID) -> AsyncIterator[str]:
        """Yield live events from a queue unique to this process subscription.

        Messages are acknowledged before yielding because this broker path is not a
        durable retry queue. If the local socket write fails, the caller owns recovery
        rather than broker redelivery into a different socket. Voice never replays old
        negotiation data. Each event rebinds the listener task's request id to the
        publisher's ``correlation_id`` (or to none), so the delivery is logged under
        the request that caused it, on whichever process receives it.
        """
        await self.prepare_subscription(channel_id)
        channel, queue = self._subscriptions[channel_id]
        try:
            async with queue.iterator() as messages:
                async for message in messages:
                    await message.ack()
                    bind_request_id(accepted_request_id(message.correlation_id))
                    yield message.body.decode("utf-8")
        finally:
            current = self._subscriptions.get(channel_id)
            if not channel.is_closed:
                await channel.close()
            if current == (channel, queue):
                self._subscriptions.pop(channel_id, None)

    async def release_subscription(self, channel_id: UUID) -> None:
        """Close a channel prepared for a subscriber that no longer exists.

        The mapping is removed only after channel closure succeeds. Retaining it on
        failure gives the manager a concrete resource to retry; popping first would
        leak the exclusive queue while making later preparation incorrectly succeed.
        """
        subscription = self._subscriptions.get(channel_id)
        if subscription is None:
            return
        channel, _queue = subscription
        if not channel.is_closed:
            await channel.close()
        if self._subscriptions.get(channel_id) == subscription:
            self._subscriptions.pop(channel_id, None)

    async def prepare_subscription(self, channel_id: UUID) -> None:
        """Create this process's transient queue before admitting a socket.

        One exclusive, auto-delete queue is bound to the channel routing key, causing
        RabbitMQ to copy the event to every Communications process with local users.
        Partial setup closes its channel and raises a safe subscription error so the
        manager never records a local subscriber without a live binding.
        """
        if channel_id in self._subscriptions:
            return
        channel: AbstractRobustChannel | None = None
        try:
            await self._connect()
            if self._connection is None or self._connection.is_closed:
                raise RuntimeError("RabbitMQ fan-out connection is unavailable")
            channel = await self._connection.channel()
            exchange = await channel.declare_exchange(
                self._settings.fanout_exchange,
                type=aio_pika.ExchangeType.DIRECT,
                durable=True,
            )
            queue = await channel.declare_queue(exclusive=True, auto_delete=True)
            await queue.bind(exchange, routing_key=self._routing_key(channel_id))
            self._subscriptions[channel_id] = (channel, queue)
        except Exception as exc:
            if channel is not None and not channel.is_closed:
                await channel.close()
            raise FanoutSubscriptionError("live channel subscription is unavailable") from exc

    async def is_ready(self) -> bool:
        """Probe whether this process can currently reach its live-delivery broker.

        Readiness may reconnect, but it does not publish a message or prove every
        future per-channel declaration will succeed. Broker failure affects admission
        and live fan-out, not liveness or already-committed MongoDB history.
        """
        try:
            await self._connect()
        except Exception:
            return False
        return (
            self._connection is not None
            and not self._connection.is_closed
            and self._connection.connected.is_set()
        )

    async def close(self) -> None:
        """Release every subscriber channel before closing the shared connection.

        The connection manager has already cancelled listener tasks. This method owns
        final broker teardown only; it intentionally does not preserve queued events,
        because the caller owns text recovery or a fresh voice join.
        """
        for channel, _queue in self._subscriptions.values():
            if not channel.is_closed:
                await channel.close()
        self._subscriptions.clear()
        if self._publish_channel is not None and not self._publish_channel.is_closed:
            await self._publish_channel.close()
        self._publish_channel = None
        self._publish_exchange = None
        if self._connection is not None and not self._connection.is_closed:
            await self._connection.close()
        self._connection = None
