"""Publish Users identity events to RabbitMQ with confirms and mandatory routing.

The adapter owns one reusable AMQP connection and channel. It never receives plaintext
recovery content: the application passes an already serialized protected event. A
failure closes the connection so the next durable outbox attempt starts from a clean
broker session. Session-revocation events share this transport but not recovery's
protected payload or business lifecycle; each owning worker validates its event before
calling the adapter.
"""

import asyncio
import logging
from contextlib import suppress
from datetime import datetime
from typing import Protocol
from uuid import UUID

import aio_pika
from aio_pika.abc import AbstractChannel, AbstractConnection, AbstractExchange

from app.core.config import RabbitMqSettings

logger = logging.getLogger(__name__)

EVENTS_EXCHANGE = "discordia.events"


class SerializedIdentityEvent(Protocol):
    """Expose only transport metadata already approved by an owning worker.

    The adapter does not interpret identity business data. Recovery and session
    revocation publishers must validate and serialize their versioned contracts first,
    allowing this boundary to handle confirmation, routing, and connection lifecycle
    without learning secrets or mutable database models.
    """

    event_id: UUID
    event_type: str
    occurred_at: datetime
    body: bytes


class RabbitMqIdentityEventPublisher:
    """Act as Users' client-side connection to the external RabbitMQ broker.

    This adapter is not a server, Gateway handler, or event consumer. Identity workers
    call it with already validated serialized events; it opens and reuses the AMQP
    connection, publishes to the configured events exchange, and returns only after
    RabbitMQ confirms that a bound queue accepted the route. Consumers act
    independently after this adapter returns, so confirmation does not prove a socket
    was evicted or an email was delivered.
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
        self._events_exchange = settings.events_exchange
        self._connection: AbstractConnection | None = None
        self._channel: AbstractChannel | None = None
        self._exchange: AbstractExchange | None = None
        self._publish_lock = asyncio.Lock()

    async def publish(self, event: SerializedIdentityEvent) -> None:
        """Publish one protected event and fail on nack, timeout, or missing route.

        Persistent delivery, publisher confirms, and mandatory routing establish only
        that RabbitMQ accepted and routed the event. They do not prove Notifications
        consumed it or SMTP delivered mail; the outbox worker records this narrower
        boundary and retries every non-confirmed outcome.

        The Debug line names the event by ID and type only, never its body. The same
        ``event_id`` appears on the Info line of the request that staged the event,
        which is how a publication is traced back to its request.
        """
        async with self._publish_lock:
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
                    # A live cue has no durable queue; with no relay connected it is dropped.
                    mandatory=getattr(event, "mandatory", True),
                    timeout=self._publish_timeout_seconds,
                )
                if not confirmation:
                    raise RuntimeError("RabbitMQ did not confirm identity event publication")
            except Exception:
                await self._reset()
                raise
        logger.debug(
            "Identity event confirmed by RabbitMQ",
            extra={"event_id": event.event_id, "event_type": event.event_type},
        )

    async def close(self) -> None:
        """Release the shared publisher channel and connection at lifespan shutdown.

        Both background workers must stop before this call. Resetting cached references
        first ensures no later retry can mistake a half-closed channel for a usable
        session, while cleanup exceptions remain suppressed during final teardown.
        """
        await self._reset()

    async def _get_exchange(self) -> AbstractExchange:
        """Return a confirmed channel for the pre-provisioned events exchange.

        ``ensure=True`` fails when deployment topology is missing instead of silently
        declaring a conflicting exchange. The publish lock guarantees that recovery
        and revocation workers cannot race creation or replacement of the shared
        connection state.
        """
        if self._connection is None or self._connection.is_closed:
            self._connection = await aio_pika.connect(
                **self._connection_parameters,
                client_properties={"connection_name": "discordia-users-recovery-publisher"},
            )
            self._channel = await self._connection.channel(
                publisher_confirms=True,
                on_return_raises=True,
            )
            self._exchange = await self._channel.get_exchange(
                self._events_exchange,
                ensure=True,
            )
            logger.debug("RabbitMQ publisher connected")
        if self._exchange is None:
            raise RuntimeError("RabbitMQ recovery exchange is unavailable")
        return self._exchange

    async def _reset(self) -> None:
        """Invalidate cached broker state before best-effort physical cleanup.

        Publication failures can leave acknowledgement state ambiguous. Dropping every
        cached handle forces the durable worker's next attempt onto a fresh connection;
        suppressed close errors do not change the outbox row's retry decision.
        """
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


# Keep the public recovery name while existing callers migrate to the broader adapter name.
RabbitMqRecoveryEventPublisher = RabbitMqIdentityEventPublisher
