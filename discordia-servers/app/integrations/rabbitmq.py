"""Connect Servers' community event outbox and deletion receipts to RabbitMQ.

The exchange carries membership, permission-invalidation, and deletion events, while
Servers owns separate durable work queues for deletion acknowledgements and moderation
audit events. Multiple Servers instances compete because only one needs to update
their shared PostgreSQL state.
"""

import asyncio
import logging
from datetime import datetime
from uuid import UUID

import aio_pika
from aio_pika.abc import AbstractIncomingMessage, AbstractRobustChannel, AbstractRobustConnection
from pydantic import ValidationError

from app.core.config import RabbitMqSettings
from app.core.request_context import accepted_request_id, bound_request_id
from app.modules.community.community_events import (
    HISTORY_ACK,
    LIVE_DISPATCH_EVENT,
    MODERATOR_MESSAGE_DELETED,
    SERVER_HISTORY_ACK,
    SERVER_STATE_ACK,
    STATE_ACK,
    InboundCommunityEventHandler,
)

logger = logging.getLogger(__name__)
ACK_QUEUE = "discordia.servers.channel-deletion-acks.v1"
DEAD_LETTER_EXCHANGE = "discordia.servers.dead-letter"
DEAD_LETTER_QUEUE = f"{ACK_QUEUE}.dlq"
AUDIT_QUEUE = "discordia.servers.moderation-audit.v1"
AUDIT_DEAD_LETTER_QUEUE = f"{AUDIT_QUEUE}.dlq"


class RabbitMqCommunityTransport:
    """Own a confirmed community publisher and deletion acknowledgement consumer.

    Publication requires a routable broker confirmation but never proves a consumer
    applied the event. Permission consumers must requery Servers and tolerate duplicate
    stable IDs. A deletion receipt is acknowledged only after Servers commits its
    matching tombstone update; invalid receipts dead-letter and transient database
    failures requeue so neither remote owner is falsely marked complete.

    A delivery's AMQP ``correlation_id`` is bound as the request identifier while
    it is handled, so its log lines join the request that caused the event.
    Servers sets no ``correlation_id`` itself: every publication is made later by
    the outbox worker, outside the request, and the outbox row stores no
    identifier to carry over.
    """

    def __init__(self, settings: RabbitMqSettings, handler: InboundCommunityEventHandler) -> None:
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
        await self._declare_work_queue(
            dead_exchange,
            queue_name=ACK_QUEUE,
            dead_queue_name=DEAD_LETTER_QUEUE,
            routing_keys=(HISTORY_ACK, STATE_ACK, SERVER_HISTORY_ACK, SERVER_STATE_ACK),
        )
        await self._declare_work_queue(
            dead_exchange,
            queue_name=AUDIT_QUEUE,
            dead_queue_name=AUDIT_DEAD_LETTER_QUEUE,
            routing_keys=(MODERATOR_MESSAGE_DELETED,),
        )
        logger.info("Community event transport started exchange=%s", self._settings.events_exchange)

    async def _declare_work_queue(
        self,
        dead_exchange: aio_pika.abc.AbstractExchange,
        *,
        queue_name: str,
        dead_queue_name: str,
        routing_keys: tuple[str, ...],
    ) -> None:
        """Declare one durable queue with an isolated dead-letter destination."""
        assert self._channel is not None and self._exchange is not None
        dead_queue = await self._channel.declare_queue(dead_queue_name, durable=True)
        await dead_queue.bind(dead_exchange, routing_key=queue_name)
        queue = await self._channel.declare_queue(
            queue_name,
            durable=True,
            arguments={
                "x-dead-letter-exchange": DEAD_LETTER_EXCHANGE,
                "x-dead-letter-routing-key": queue_name,
            },
        )
        for routing_key in routing_keys:
            await queue.bind(self._exchange, routing_key=routing_key)
        await queue.consume(self._on_message)

    async def publish(
        self, event_id: UUID, occurred_at: datetime, event_type: str, body: bytes
    ) -> None:
        """Send one persisted event with its type as the routing key.

        Business events are mandatory: an unroutable one must stay pending rather
        than vanish. Live events are the exception. With no Communications process
        bound there is no socket to deliver to, and reconnecting clients re-read
        current state, so requiring a route would only retry them forever.
        """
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
            mandatory=event_type != LIVE_DISPATCH_EVENT,
            timeout=self._settings.publish_timeout_seconds,
        )
        if not confirmation:
            raise RuntimeError("RabbitMQ did not confirm community event")

    async def _on_message(self, message: AbstractIncomingMessage) -> None:
        """Commit a valid inbound event before ACK; retain transient failures for retry."""
        with bound_request_id(accepted_request_id(message.correlation_id)):
            try:
                await self._handler.handle(message.routing_key, message.body)
            except (ValueError, ValidationError):
                logger.warning(
                    "Invalid inbound community event dead-lettered type=%s", message.routing_key
                )
                await message.reject(requeue=False)
            except Exception:
                logger.exception(
                    "Inbound community event remains pending type=%s", message.routing_key
                )
                await asyncio.sleep(1)
                await message.nack(requeue=True)
            else:
                logger.debug(
                    "Inbound community event applied type=%s message_id=%s",
                    message.routing_key,
                    message.message_id,
                )
                await message.ack()

    async def close(self) -> None:
        """Close the broker connection after the outbox worker has stopped."""
        if self._connection is not None:
            await self._connection.close()
