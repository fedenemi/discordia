"""Publish recovery events to RabbitMQ with confirms and mandatory routing.

The adapter owns one reusable AMQP connection and channel. It never receives plaintext
recovery content: the application passes an already serialized protected event. A
failure closes the connection so the next durable outbox attempt starts from a clean
broker session.
"""

from contextlib import suppress

import aio_pika
from aio_pika.abc import AbstractChannel, AbstractConnection, AbstractExchange

from app.core.config import RabbitMqSettings
from app.modules.identity.recovery.publisher import SerializedRecoveryEvent

EVENTS_EXCHANGE = "discordia.events"


class RabbitMqRecoveryEventPublisher:
    """Act as Users' client-side connection to the external RabbitMQ broker.

    This adapter is not a server, Gateway handler, or event consumer. The recovery
    worker calls it with an already protected event; it opens and reuses the AMQP
    connection, publishes to ``discordia.events``, and returns only after RabbitMQ
    confirms that a bound queue accepted the route. Notifications consumes the event
    independently after this adapter has returned.
    """

    def __init__(self, settings: RabbitMqSettings) -> None:
        """Validate broker settings and retain one reconnectable broker session.

        Connection parameters expose the secret only at this adapter boundary. No
        socket is opened during construction; the first publish connects, and any
        ambiguous broker failure clears the cached resources so a durable retry starts
        with a fresh channel.
        """
        self._connection_parameters = settings.connection_parameters
        self._publish_timeout_seconds = settings.publish_timeout_seconds
        self._connection: AbstractConnection | None = None
        self._channel: AbstractChannel | None = None
        self._exchange: AbstractExchange | None = None

    async def publish(self, event: SerializedRecoveryEvent) -> None:
        """Publish one protected event and fail on nack, timeout, or missing route.

        Persistent delivery, publisher confirms, and mandatory routing establish only
        that RabbitMQ accepted and routed the event. They do not prove Notifications
        consumed it or SMTP delivered mail; the outbox worker records this narrower
        boundary and retries every non-confirmed outcome.
        """
        try:
            exchange = await self._get_exchange()
            confirmation = await exchange.publish(
                aio_pika.Message(
                    body=event.body,
                    content_type="application/json",
                    content_encoding="utf-8",
                    delivery_mode=aio_pika.DeliveryMode.PERSISTENT,
                    message_id=str(event.event_id),
                    timestamp=event.occurred_at,
                    type=event.event_type,
                    app_id="discordia-users",
                ),
                routing_key=event.event_type,
                mandatory=True,
                timeout=self._publish_timeout_seconds,
            )
            if not confirmation:
                raise RuntimeError("RabbitMQ did not confirm recovery publication")
        except Exception:
            await self._reset()
            raise

    async def close(self) -> None:
        """Release broker resources during application lifespan shutdown."""
        await self._reset()

    async def _get_exchange(self) -> AbstractExchange:
        if self._connection is None or self._connection.is_closed:
            self._connection = await aio_pika.connect(
                **self._connection_parameters,
                client_properties={"connection_name": "discordia-users-recovery-publisher"},
            )
            self._channel = await self._connection.channel(
                publisher_confirms=True,
                on_return_raises=True,
            )
            self._exchange = await self._channel.get_exchange(EVENTS_EXCHANGE, ensure=True)
        if self._exchange is None:
            raise RuntimeError("RabbitMQ recovery exchange is unavailable")
        return self._exchange

    async def _reset(self) -> None:
        channel, connection = self._channel, self._connection
        self._exchange = None
        self._channel = None
        self._connection = None
        if channel is not None and not channel.is_closed:
            with suppress(Exception):
                await channel.close()
        if connection is not None and not connection.is_closed:
            with suppress(Exception):
                await connection.close()
