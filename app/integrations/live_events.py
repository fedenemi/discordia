"""Receive every owner live event once per Communications process.

Each process binds its own exclusive, auto-delete queue to the durable events
exchange, so RabbitMQ gives every process a copy. A shared work queue would
deliver each event to one process only, while the socket that needs it may live
on another. The queue is deliberately separate from the durable revocation
queue: a malformed presentation event must never delay a security eviction.

The queue cannot replay what was published while it did not exist. Losing the
broker connection therefore refuses new session sockets, and regaining it closes
the existing ones so their clients reconnect and re-read current state.
"""

import asyncio
import logging
from uuid import uuid4

import aio_pika
from aio_pika.abc import AbstractIncomingMessage, AbstractRobustConnection

from app.core.config import RabbitMQSettings
from app.core.request_context import correlated
from app.modules.realtime.gateway_session import GatewaySessions

logger = logging.getLogger(__name__)

MEMBERSHIP_EVENT = "servers.membership_changed.v1"
LIVE_DISPATCH_EVENTS = (
    "servers.live_dispatch.v1",
    "users.live_dispatch.v1",
    "notifications.live_dispatch.v1",
)
_QUEUE_PREFIX = "discordia.communications.live.v1."
_QUEUE_LIMIT = 4096


class MemoryLiveEventConsumer:
    """Stand in for the broker when none is configured (isolated tests)."""

    def __init__(self, sessions: GatewaySessions) -> None:
        self._sessions = sessions

    async def start(self) -> None:
        self._sessions.bound = True

    async def stop(self) -> None:
        self._sessions.bound = False


class RabbitMQLiveEventConsumer:
    """Own one robust connection and this process's exclusive live queue.

    The robust connection redeclares the queue, its bindings and the consumer
    after a broker interruption. The callbacks below turn that interruption into
    the contract's recovery: unbound while disconnected, sockets closed once the
    fresh, empty queue is back. Messages are handled one at a time so a server's
    events reach its sockets in the order RabbitMQ delivered them.
    """

    def __init__(self, settings: RabbitMQSettings, sessions: GatewaySessions) -> None:
        self._settings = settings
        self._sessions = sessions
        self._queue_name = f"{_QUEUE_PREFIX}{uuid4()}"
        self._connection: AbstractRobustConnection | None = None
        self._reset_task: asyncio.Task[None] | None = None

    async def start(self) -> None:
        """Bind the process queue before any session socket can be admitted."""
        self._connection = await aio_pika.connect_robust(
            host=self._settings.host,
            port=self._settings.port,
            login=self._settings.user,
            password=self._settings.password.get_secret_value(),
            virtualhost=self._settings.virtual_host,
            ssl=self._settings.tls,
            timeout=self._settings.connection_timeout_seconds,
            client_properties={"connection_name": f"discordia-communications-live:{uuid4()}"},
        )
        channel = await self._connection.channel()
        await channel.set_qos(prefetch_count=1)
        exchange = await channel.declare_exchange(
            name=self._settings.events_exchange, type=aio_pika.ExchangeType.TOPIC, durable=True
        )
        queue = await channel.declare_queue(
            name=self._queue_name,
            durable=False,
            exclusive=True,
            auto_delete=True,
            arguments={"x-max-length": _QUEUE_LIMIT, "x-overflow": "reject-publish"},
        )
        for routing_key in (*LIVE_DISPATCH_EVENTS, MEMBERSHIP_EVENT):
            await queue.bind(exchange, routing_key=routing_key)
        await queue.consume(self._on_message)
        self._connection.close_callbacks.add(self._on_connection_lost)
        self._connection.reconnect_callbacks.add(self._on_reconnected)
        self._sessions.bound = True

    def _on_connection_lost(self, *_: object) -> None:
        """Refuse new session sockets while events cannot reach this process."""
        self._sessions.bound = False

    def _on_reconnected(self, *_: object) -> None:
        """Close sockets that may have missed events, then admit new ones again."""
        self._reset_task = asyncio.create_task(self._reset())

    async def _reset(self) -> None:
        await self._sessions.queue_reset()
        self._sessions.bound = True

    @correlated
    async def _on_message(self, message: AbstractIncomingMessage) -> None:
        """Relay one event and always acknowledge it.

        Nothing is requeued: this queue is a transient copy and the owner's
        outbox, not this process, is the durable record. An unexpected failure is
        converted into a resync of every local socket so the change it carried is
        still picked up, then acknowledged so it cannot block later events.
        """
        try:
            if message.routing_key == MEMBERSHIP_EVENT:
                self._sessions.membership_changed(message.body)
            else:
                await self._sessions.deliver(message.body)
        except Exception as error:
            logger.warning("Live event relay failed: %s", type(error).__name__)
            await self._sessions.resync_all()
        finally:
            await message.ack()

    async def stop(self) -> None:
        """Stop receiving, then close the session sockets and the connection."""
        if self._connection is not None:
            self._connection.close_callbacks.discard(self._on_connection_lost)
            self._connection.reconnect_callbacks.discard(self._on_reconnected)
        if self._reset_task is not None:
            self._reset_task.cancel()
            await asyncio.gather(self._reset_task, return_exceptions=True)
        await self._sessions.close()
        if self._connection is not None:
            await self._connection.close()
