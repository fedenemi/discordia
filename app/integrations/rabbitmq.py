import json
import logging
from typing import Protocol
from uuid import UUID

import aio_pika
from aio_pika.abc import AbstractExchange, AbstractRobustChannel, AbstractRobustConnection

from app.core.config import RabbitMQSettings

logger = logging.getLogger(__name__)


class EventPublisher(Protocol):
    """Contract for publishing domain events to an external message broker."""

    async def publish(self, exchange_name: str, routing_key: str, body: bytes) -> None:
        """Publish raw event payload bytes to the target exchange with a routing key."""
        ...

    async def close(self) -> None:
        """Release underlying broker connections and channels."""
        ...


class RabbitMQEventPublisher:
    """Publish domain events to RabbitMQ over a robust asynchronous connection."""

    def __init__(self, settings: RabbitMQSettings) -> None:
        self._settings = settings
        self._connection: AbstractRobustConnection | None = None
        self._channel: AbstractRobustChannel | None = None
        self._exchanges: dict[str, AbstractExchange] = {}

    async def connect(self) -> None:
        """Establish the robust connection and open an internal channel."""
        if self._connection is None or self._connection.is_closed:
            self._connection = await aio_pika.connect_robust(
                host=self._settings.host,
                port=self._settings.port,
                login=self._settings.user,
                password=self._settings.password.get_secret_value(),
                virtualhost=self._settings.virtual_host,
                timeout=self._settings.connection_timeout_seconds,
            )
            self._channel = await self._connection.channel()
            self._exchanges.clear()

    async def publish(self, exchange_name: str, routing_key: str, body: bytes) -> None:
        """Publish raw event payload bytes to the target exchange with a routing key.

        Declares the topic exchange idempotently as durable before publishing.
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
        await exchange.publish(message, routing_key=routing_key)

    async def close(self) -> None:
        """Close the channel and underlying RabbitMQ connection cleanly."""
        if self._channel is not None and not self._channel.is_closed:
            await self._channel.close()
            self._channel = None
        if self._connection is not None and not self._connection.is_closed:
            await self._connection.close()
            self._connection = None
        self._exchanges.clear()


class MemoryEventPublisher:
    """In-memory event publisher for isolated testing and fallback development."""

    def __init__(self) -> None:
        self.published_events: list[tuple[str, str, bytes]] = []

    async def publish(self, exchange_name: str, routing_key: str, body: bytes) -> None:
        """Record published event envelope in memory."""
        self.published_events.append((exchange_name, routing_key, body))

    async def close(self) -> None:
        """Clean up in-memory publisher resources."""
        self.published_events.clear()


class RevocationHandler(Protocol):
    """Callback contract for handling revoked user access."""

    async def handle_revocation(self, user_id: UUID) -> None:
        """Invoked when a user's access or session is revoked."""
        ...


class RabbitMQRevocationConsumer:
    """Consume domain revocation events from RabbitMQ and dispatch to handler."""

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

    async def start(self) -> None:
        """Connect to RabbitMQ, declare anonymous queue and start consuming."""
        if self._connection is None or self._connection.is_closed:
            self._connection = await aio_pika.connect_robust(
                host=self._settings.host,
                port=self._settings.port,
                login=self._settings.user,
                password=self._settings.password.get_secret_value(),
                virtualhost=self._settings.virtual_host,
                timeout=self._settings.connection_timeout_seconds,
            )

        self._channel = await self._connection.channel()
        exchange = await self._channel.declare_exchange(
            name=self._settings.events_exchange,
            type=aio_pika.ExchangeType.TOPIC,
            durable=True,
        )

        queue = await self._channel.declare_queue(exclusive=True, auto_delete=True)
        await queue.bind(exchange, routing_key="servers.membership_changed.v1")
        await queue.bind(exchange, routing_key="users.session_revoked.v1")

        self._consumer_tag = await queue.consume(self._on_message)

    async def _on_message(self, message: aio_pika.abc.AbstractIncomingMessage) -> None:
        """Process incoming revocation event message."""
        async with message.process():
            try:
                data = json.loads(message.body)
                routing_key = message.routing_key

                user_id_raw: str | None = None
                if routing_key == "servers.membership_changed.v1":
                    payload = data.get("payload", {})
                    if payload.get("present") is False:
                        user_id_raw = payload.get("user_id")
                elif routing_key == "users.session_revoked.v1":
                    payload = data.get("payload", {})
                    user_id_raw = payload.get("user_id")

                if user_id_raw is not None:
                    user_id = UUID(user_id_raw)
                    await self._handler.handle_revocation(user_id)
            except Exception as exc:
                logger.warning("Failed to process revocation event: %s", exc)

    async def stop(self) -> None:
        """Stop consumer and release channel resources."""
        if self._channel is not None and not self._channel.is_closed:
            await self._channel.close()
            self._channel = None
        if self._connection is not None and not self._connection.is_closed:
            await self._connection.close()
            self._connection = None


class MemoryRevocationConsumer:
    """In-memory revocation consumer for testing without external broker."""

    def __init__(self, handler: RevocationHandler) -> None:
        self._handler = handler

    async def simulate_revocation(self, user_id: UUID) -> None:
        """Simulate incoming revocation event."""
        await self._handler.handle_revocation(user_id)

    async def start(self) -> None:
        """No-op start for memory consumer."""
        pass

    async def stop(self) -> None:
        """No-op stop for memory consumer."""
        pass
