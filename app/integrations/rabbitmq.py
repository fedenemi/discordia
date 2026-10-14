"""Connect Servers' community event outbox and deletion receipts to RabbitMQ.

The exchange carries membership, permission-invalidation, and deletion events, while
Servers owns one backward-compatible durable queue for channel and server deletion
acknowledgements. It is a work queue: multiple Servers instances compete for receipts
because only one needs to update their shared PostgreSQL row.
"""

import asyncio
import logging
from datetime import datetime
from uuid import UUID

import aio_pika
from aio_pika.abc import AbstractIncomingMessage, AbstractRobustChannel, AbstractRobustConnection
from pydantic import ValidationError

from app.core.config import RabbitMqSettings
from app.modules.community.community_events import (
    HISTORY_ACK,
    SERVER_HISTORY_ACK,
    SERVER_STATE_ACK,
    STATE_ACK,
    DeletionAcknowledgementHandler,
)

logger = logging.getLogger(__name__)
ACK_QUEUE = "discordia.servers.channel-deletion-acks.v1"
DEAD_LETTER_EXCHANGE = "discordia.servers.dead-letter"
DEAD_LETTER_QUEUE = f"{ACK_QUEUE}.dlq"


class RabbitMqCommunityTransport:
    """Own a confirmed community publisher and deletion acknowledgement consumer.

    Publication requires a routable broker confirmation but never proves a consumer
    applied the event. Permission consumers must requery Servers and tolerate duplicate
    stable IDs. A deletion receipt is acknowledged only after Servers commits its
    matching tombstone update; invalid receipts dead-letter and transient database
    failures requeue so neither remote owner is falsely marked complete.
    """

    def __init__(self, settings: RabbitMqSettings, handler: DeletionAcknowledgementHandler) -> None:
        self._settings = settings
        self._handler = handler
        self._connection: AbstractRobustConnection | None = None
        self._channel: AbstractRobustChannel | None = None
        self._exchange: aio_pika.abc.AbstractExchange | None = None

    async def start(self) -> None:
        """Declare only Servers-owned receipt queues and bind the agreed event types."""
        self._connection = await aio_pika.connect_robust(
            host=self._settings.host,
            port=self._settings.port,
            login=self._settings.user,
            password=self._settings.password.get_secret_value(),
            virtualhost=self._settings.virtual_host,
            timeout=self._settings.connection_timeout_seconds,
        )
        self._channel = await self._connection.channel(
            publisher_confirms=True, on_return_raises=True
        )
        self._exchange = await self._channel.declare_exchange(
            self._settings.events_exchange, aio_pika.ExchangeType.TOPIC, durable=True
        )
        dead_exchange = await self._channel.declare_exchange(
            DEAD_LETTER_EXCHANGE, aio_pika.ExchangeType.DIRECT, durable=True
        )
        dead_queue = await self._channel.declare_queue(DEAD_LETTER_QUEUE, durable=True)
        await dead_queue.bind(dead_exchange, routing_key=ACK_QUEUE)
        queue = await self._channel.declare_queue(
            ACK_QUEUE,
            durable=True,
            arguments={
                "x-dead-letter-exchange": DEAD_LETTER_EXCHANGE,
                "x-dead-letter-routing-key": ACK_QUEUE,
            },
        )
        for routing_key in (HISTORY_ACK, STATE_ACK, SERVER_HISTORY_ACK, SERVER_STATE_ACK):
            await queue.bind(self._exchange, routing_key=routing_key)
        await queue.consume(self._on_message)

    async def publish(
        self, event_id: UUID, occurred_at: datetime, event_type: str, body: bytes
    ) -> None:
        """Send one persisted event with its type as the routing key."""
        if self._exchange is None:
            raise RuntimeError("RabbitMQ community exchange is unavailable")
        confirmation = await self._exchange.publish(
            aio_pika.Message(
                body=body,
                content_type="application/json",
                delivery_mode=aio_pika.DeliveryMode.PERSISTENT,
                message_id=str(event_id),
                timestamp=occurred_at,
                type=event_type,
                app_id="discordia-servers",
            ),
            routing_key=event_type,
            mandatory=True,
            timeout=self._settings.publish_timeout_seconds,
        )
        if not confirmation:
            raise RuntimeError("RabbitMQ did not confirm community event")

    async def _on_message(self, message: AbstractIncomingMessage) -> None:
        """Commit a valid receipt before ACK; retain transient failures for retry."""
        try:
            await self._handler.handle(message.routing_key, message.body)
        except (ValueError, ValidationError):
            logger.warning("Invalid deletion acknowledgement dead-lettered")
            await message.reject(requeue=False)
        except Exception:
            logger.exception("Deletion acknowledgement remains pending")
            await asyncio.sleep(1)
            await message.nack(requeue=True)
        else:
            await message.ack()

    async def close(self) -> None:
        """Close the broker connection after the outbox worker has stopped."""
        if self._connection is not None:
            await self._connection.close()
