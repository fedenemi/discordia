"""Consume Notifications unread signals once per Communications process.

The exclusive queue is a fan-out copy for every socket-owning process, not shared work
that RabbitMQ may give to only one replica. The adapter validates metadata before
dispatch, retries local registration in order, and acknowledges only after every local
socket control is registered or terminal poison recovery is recorded. It never stores
unread values or message content.
"""

from __future__ import annotations

import asyncio
import json
import logging
from asyncio import sleep as _monitor_sleep
from contextlib import suppress
from uuid import UUID, uuid4

import aio_pika
from aio_pika.abc import (
    AbstractRobustChannel,
    AbstractRobustConnection,
    AbstractRobustQueue,
)

from app.core.config import RabbitMQSettings
from app.core.request_context import correlated
from app.modules.realtime.notification_schemas import parse_unread_event

logger = logging.getLogger(__name__)

_EXCHANGE = "discordia.notifications.unread"
_CHANGED = "notifications.unread.changed.v1"
_CHECKPOINT = "notifications.unread.checkpoint.v1"
_ROUTING_KEYS = (_CHANGED, _CHECKPOINT)
_QUEUE_PREFIX = "discordia.communications.unread.v1."
_FAILED_QUEUE = "discordia.communications.unread.v1.failed"
_QUEUE_LIMIT = 4096
_FAILED_TTL_MS = 7 * 24 * 60 * 60 * 1000
_RETRY_DELAYS = (0.25, 1.0, 4.0, 16.0)
_QUEUE_RETRY_SECONDS = 1.0
_SAFE_FAILURE_CODES = {"invalid_event", "delivery_failed"}


class RabbitMQUnreadConsumer:
    """Fan out unread invalidations and checkpoints to every active process.

    Each instance owns one robust broker connection, a process-epoch exclusive queue,
    and a serial callback. The durable metadata-only failed queue records terminal local
    failures for seven days; it never receives the original payload. Queue loss closes
    participating sockets because an exclusive queue cannot replay the missing signal.
    """

    def __init__(self, settings: RabbitMQSettings, feed: object) -> None:
        self._settings = settings
        self._feed = feed
        self._connection: AbstractRobustConnection | None = None
        self._channel: AbstractRobustChannel | None = None
        self._probe_channel: AbstractRobustChannel | None = None
        self._queue: AbstractRobustQueue | None = None
        self._consumer_tag: str | None = None
        self._queue_name = f"{_QUEUE_PREFIX}{uuid4()}"
        self._monitor_task: asyncio.Task[None] | None = None
        self._queue_loss_task: asyncio.Task[None] | None = None
        self._queue_loss_lock = asyncio.Lock()
        self._probe_lock = asyncio.Lock()
        self._stopped = False
        self._queue_lost = False
        self._callback_failed = False
        self._reconnect_callback_registered = False
        self._feed.consumer = self

    @property
    def queue_name(self) -> str:
        """Expose the process-specific queue identity for lifecycle diagnostics."""
        return self._queue_name

    async def start(self) -> None:
        """Declare exact broadcast bindings before readiness can admit new sockets."""
        self._stopped = False
        self._queue_lost = False
        try:
            await self._open_consumer()
        except Exception:
            self._queue_lost = True
            await self._close_broker_resources()
            raise
        self._monitor_task = asyncio.create_task(self._monitor_queue())

    async def _open_consumer(self) -> None:
        """Create the process-owned connection, exclusive queue, bindings, and callback."""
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
                    "connection_name": f"discordia-communications-unread:{self._queue_name}"
                },
            )
        if not self._reconnect_callback_registered:
            self._connection.reconnect_callbacks.add(self._on_broker_reconnected)
            self._reconnect_callback_registered = True
        self._channel = await self._connection.channel(publisher_confirms=True)
        await self._channel.set_qos(prefetch_count=1)
        exchange = await self._channel.declare_exchange(
            name=_EXCHANGE,
            type=aio_pika.ExchangeType.TOPIC,
            durable=True,
        )
        self._queue = await self._channel.declare_queue(
            name=self._queue_name,
            durable=False,
            exclusive=True,
            auto_delete=True,
            arguments={"x-max-length": _QUEUE_LIMIT, "x-overflow": "reject-publish"},
        )
        for routing_key in _ROUTING_KEYS:
            await self._queue.bind(exchange, routing_key=routing_key)
        await self._channel.declare_queue(
            name=_FAILED_QUEUE,
            durable=True,
            exclusive=False,
            auto_delete=False,
            arguments={"x-message-ttl": _FAILED_TTL_MS},
        )
        self._consumer_tag = await self._queue.consume(self._on_message)
        self._probe_channel = await self._connection.channel(publisher_confirms=False)

    async def is_ready(self) -> bool:
        """Confirm that RabbitMQ still has a live consumer on the process queue."""
        if not self._has_local_binding():
            if not self._stopped and self._connection is not None:
                self._schedule_queue_loss()
            return False
        async with self._probe_lock:
            if not self._has_local_binding():
                return False
            try:
                async with asyncio.timeout(self._settings.connection_timeout_seconds):
                    queue = await self._probe_channel.declare_queue(
                        name=self._queue_name,
                        passive=True,
                        robust=False,
                    )
            except Exception:
                self._schedule_queue_loss()
                return False
        declaration = getattr(queue, "declaration_result", None)
        consumer_count = getattr(declaration, "consumer_count", None)
        message_count = getattr(declaration, "message_count", None)
        if type(message_count) is int:
            self._set_delivery_degraded("consumer_backlog", message_count > 0)
        if isinstance(consumer_count, int) and consumer_count < 1:
            self._schedule_queue_loss()
            return False
        return self._has_local_binding()

    def _on_broker_reconnected(self, _connection: object) -> None:
        """Close old baselines after reconnect because the exclusive queue lost history."""
        self._schedule_queue_loss()

    def _schedule_queue_loss(self) -> None:
        """Mark readiness false immediately and retire the queue outside feed locks."""
        if self._stopped or self._queue_lost:
            return
        self._queue_lost = True
        self._queue_loss_task = asyncio.create_task(self._handle_queue_loss(marked=True))

    def _has_local_binding(self) -> bool:
        """Check local lifecycle state before asking the broker to confirm its queue."""
        return (
            not self._stopped
            and not self._queue_lost
            and self._connection is not None
            and not self._connection.is_closed
            and self._connection.connected.is_set()
            and self._channel is not None
            and not self._channel.is_closed
            and self._probe_channel is not None
            and not self._probe_channel.is_closed
            and self._queue is not None
            and self._consumer_tag is not None
        )

    async def _monitor_queue(self) -> None:
        """Detect exclusive queue loss before a socket could keep a false live baseline."""
        try:
            while not self._stopped:
                await _monitor_sleep(0.5)
                if self._stopped:
                    return
                if await self.is_ready():
                    continue
                loss_task = self._queue_loss_task
                if loss_task is not None:
                    await loss_task
                else:
                    await self._handle_queue_loss()
                await self._recover_consumer()
                return
        except asyncio.CancelledError:
            raise

    async def _recover_consumer(self) -> None:
        """Retry an exclusive queue after old socket baselines have been retired.

        The monitor handles queue loss first because this per-process queue cannot
        replay invalidations missed while unbound. Failed opens keep readiness false,
        clean up partial broker resources, and retry with bounded exponential delay;
        cancellation exits immediately. A successful bind clears the loss flag and
        restarts monitoring, allowing new sessions to establish fresh baselines without
        claiming that missed events were replayed.
        """
        delay = _QUEUE_RETRY_SECONDS
        while not self._stopped:
            await _monitor_sleep(delay)
            if self._stopped:
                return
            try:
                await self._open_consumer()
            except asyncio.CancelledError:
                raise
            except Exception:
                self._queue_lost = True
                try:
                    await self._close_broker_resources()
                except Exception:
                    logger.exception("Failed to clean up an unread queue recovery attempt")
                delay = min(delay * 2, _RETRY_DELAYS[-1])
                logger.warning("Unread queue recovery failed; retry_in_seconds=%s", delay)
                continue
            self._queue_lost = False
            self._monitor_task = asyncio.create_task(self._monitor_queue())
            return

    async def _handle_queue_loss(self, *, marked: bool = False) -> None:
        """Close participants before replacing a queue that cannot replay missed signals."""
        async with self._queue_loss_lock:
            if self._stopped or (self._queue_lost and not marked):
                return
            self._queue_lost = True
            try:
                await self._feed.queue_reset()
            except Exception:
                logger.exception("Failed to close sockets after unread queue loss")
            finally:
                try:
                    await self._close_broker_resources()
                except Exception:
                    logger.exception("Failed to close broker resources after unread queue loss")
                if marked:
                    self._queue_loss_task = None

    @staticmethod
    def _safe_metadata(raw: bytes, routing_key: str, failure_code: str) -> dict[str, str]:
        """Extract only canonical event identity and a closed safe failure category."""
        if failure_code not in _SAFE_FAILURE_CODES:
            failure_code = "delivery_failed"
        metadata = {"failure_code": failure_code}
        if routing_key in _ROUTING_KEYS:
            metadata["type"] = routing_key
        if len(raw) > 4 * 1024:
            return metadata
        try:
            value = json.loads(raw.decode("utf-8"))
            raw_id = value.get("id") if isinstance(value, dict) else None
            if isinstance(raw_id, str) and str(UUID(raw_id)) == raw_id:
                metadata["id"] = raw_id
            raw_type = value.get("type") if isinstance(value, dict) else None
            if raw_type in _ROUTING_KEYS:
                metadata["type"] = raw_type
        except (
            UnicodeDecodeError,
            json.JSONDecodeError,
            ValueError,
            TypeError,
            RecursionError,
        ):
            pass
        return metadata

    async def _publish_failure(self, metadata: dict[str, str]) -> None:
        """Persist only safe metadata in the seven-day dead-letter queue."""
        if self._channel is None or self._channel.is_closed:
            raise RuntimeError("unread failure queue is unavailable")
        message = aio_pika.Message(
            body=json.dumps(metadata, separators=(",", ":")).encode("utf-8"),
            content_type="application/json",
            delivery_mode=aio_pika.DeliveryMode.PERSISTENT,
        )
        await self._channel.default_exchange.publish(
            message,
            routing_key=_FAILED_QUEUE,
            timeout=self._settings.connection_timeout_seconds,
        )

    @correlated
    async def _on_message(self, message: aio_pika.abc.AbstractIncomingMessage) -> None:
        """Validate and ACK only registered controls, exposing pending local work."""
        self._set_delivery_degraded("consumer_pending", True)
        completed = False
        try:
            async with message.process(requeue=True):
                routing_key = message.routing_key
                try:
                    event = parse_unread_event(message.body, routing_key=routing_key)
                except ValueError:
                    metadata = self._safe_metadata(message.body, routing_key, "invalid_event")
                    await self._publish_failure(metadata)
                    await self._feed.recover(None, reason="source_gap")
                else:
                    await self._dispatch_with_retries(message, event, routing_key)
            completed = True
        finally:
            self._set_delivery_degraded("consumer_pending", False)
            self._callback_failed = not completed
            self._set_delivery_degraded("consumer_failure", self._callback_failed)

    def _set_delivery_degraded(self, reason: str, degraded: bool) -> None:
        """Forward callback health only to feed implementations with the sync hook."""
        update_health = getattr(type(self._feed), "set_consumer_degraded", None)
        if update_health is not None:
            update_health(self._feed, reason, degraded)

    async def _dispatch_with_retries(
        self,
        message: aio_pika.abc.AbstractIncomingMessage,
        event: dict[str, object],
        routing_key: str,
    ) -> None:
        """Keep source order until local registration or terminal recovery is complete."""
        handler = (
            self._feed.handle_event if routing_key == _CHANGED else self._feed.handle_checkpoint
        )
        for attempt in range(5):
            try:
                await handler(event)
                return
            except asyncio.CancelledError:
                raise
            except Exception:
                if attempt < len(_RETRY_DELAYS):
                    logger.warning("Unread control registration failed; retry=%s", attempt + 1)
                    await asyncio.sleep(_RETRY_DELAYS[attempt])
                    continue
                await self._terminal_failure(message, event, routing_key)
                return

    async def _terminal_failure(
        self,
        message: aio_pika.abc.AbstractIncomingMessage,
        event: dict[str, object],
        routing_key: str,
    ) -> None:
        """Record metadata and register local recovery before the incoming ACK."""
        metadata = self._safe_metadata(message.body, routing_key, "delivery_failed")
        await self._publish_failure(metadata)
        if routing_key == _CHANGED:
            await self._feed.recover(event, reason="source_gap")
        else:
            await self._feed.recover(None, reason="source_gap")

    async def _close_broker_resources(self) -> None:
        """Close this consumer's channel and connection after callback/queue loss."""
        channel, probe_channel, connection = (
            self._channel,
            self._probe_channel,
            self._connection,
        )
        self._channel = None
        self._probe_channel = None
        self._queue = None
        self._consumer_tag = None
        self._connection = None
        first_error: Exception | None = None
        if channel is not None and not channel.is_closed:
            try:
                await channel.close()
            except Exception as exc:
                first_error = exc
        if probe_channel is not None and not probe_channel.is_closed:
            try:
                await probe_channel.close()
            except Exception as exc:
                first_error = first_error or exc
        if connection is not None:
            if self._reconnect_callback_registered:
                with suppress(KeyError, RuntimeError):
                    connection.reconnect_callbacks.remove(self._on_broker_reconnected)
                self._reconnect_callback_registered = False
            if not connection.is_closed:
                try:
                    await connection.close()
                except Exception as exc:
                    first_error = first_error or exc
        if first_error is not None:
            raise first_error

    async def stop(self) -> None:
        """Stop queue monitoring before closing the process-owned broker resources."""
        self._stopped = True
        task = self._monitor_task
        self._monitor_task = None
        if task is not None and task is not asyncio.current_task():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        loss_task = self._queue_loss_task
        self._queue_loss_task = None
        if loss_task is not None and loss_task is not asyncio.current_task():
            await asyncio.gather(loss_task, return_exceptions=True)
        await self._close_broker_resources()


class MemoryUnreadConsumer:
    """Provide a broker-free lifecycle object for standalone development mode."""

    def __init__(self, feed: object) -> None:
        self._feed = feed
        self._running = False
        self._feed.consumer = self

    async def start(self) -> None:
        """Mark the empty local adapter available without inventing source events."""
        self._running = True

    async def stop(self) -> None:
        """Stop the broker-free adapter during the same application lifecycle."""
        self._running = False

    async def is_ready(self) -> bool:
        """Report local adapter readiness; Servers still must authorize each scope."""
        return self._running
