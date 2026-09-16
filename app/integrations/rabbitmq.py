"""RabbitMQ event publisher adapter for asynchronous domain events."""

import logging
from typing import Protocol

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
