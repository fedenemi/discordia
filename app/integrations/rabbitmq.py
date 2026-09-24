"""Connect Servers' channel-deletion outbox and receipt handler to RabbitMQ.

The exchange carries durable business events, while Servers owns a separate durable
queue for the two acknowledgements. It is a work queue: multiple Servers instances
compete for receipts because only one needs to update their shared PostgreSQL row.
"""

import asyncio
import logging
from datetime import datetime
from uuid import UUID

import aio_pika
from aio_pika.abc import AbstractIncomingMessage, AbstractRobustChannel, AbstractRobustConnection
from pydantic import ValidationError

from app.core.config import RabbitMqSettings
from app.modules.community.deletion_events import (
    DELETION_EVENT,
    HISTORY_ACK,
    STATE_ACK,
    ChannelDeletionAcknowledgementHandler,
)

logger = logging.getLogger(__name__)
ACK_QUEUE = "discordia.servers.channel-deletion-acks.v1"
DEAD_LETTER_EXCHANGE = "discordia.servers.dead-letter"
DEAD_LETTER_QUEUE = f"{ACK_QUEUE}.dlq"


class RabbitMqChannelDeletionTransport:
    """Own a confirmed publisher and one durable acknowledgement consumer.

    Publication requires a routable broker confirmation but cannot prove either
    consumer finished. A receipt is acknowledged only after Servers commits its
    matching tombstone update. Invalid receipts go to Servers' dead-letter queue;
    database failures are requeued so neither owner is falsely marked complete.
    """

    def __init__(
        self, settings: RabbitMqSettings, handler: ChannelDeletionAcknowledgementHandler
    ) -> None:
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
        for routing_key in (HISTORY_ACK, STATE_ACK):
            await queue.bind(self._exchange, routing_key=routing_key)
        await queue.consume(self._on_message)

    async def publish(self, event_id: UUID, occurred_at: datetime, body: bytes) -> None:
        """Send one persistent request and require a confirmed, routable outcome."""
        if self._exchange is None:
            raise RuntimeError("RabbitMQ channel deletion exchange is unavailable")
        confirmation = await self._exchange.publish(
            aio_pika.Message(
                body=body,
                content_type="application/json",
                delivery_mode=aio_pika.DeliveryMode.PERSISTENT,
                message_id=str(event_id),
                timestamp=occurred_at,
                type=DELETION_EVENT,
                app_id="discordia-servers",
            ),
            routing_key=DELETION_EVENT,
            mandatory=True,
            timeout=self._settings.publish_timeout_seconds,
        )
        if not confirmation:
            raise RuntimeError("RabbitMQ did not confirm channel deletion")

    async def _on_message(self, message: AbstractIncomingMessage) -> None:
        """Commit a valid receipt before ACK; retain transient failures for retry."""
        try:
            await self._handler.handle(message.routing_key, message.body)
        except (ValueError, ValidationError):
            logger.warning("Invalid channel deletion acknowledgement dead-lettered")
            await message.reject(requeue=False)
        except Exception:
            logger.exception("Channel deletion acknowledgement remains pending")
            await asyncio.sleep(1)
            await message.nack(requeue=True)
        else:
            await message.ack()

    async def close(self) -> None:
        """Close the broker connection after the outbox worker has stopped."""
        if self._connection is not None:
            await self._connection.close()
