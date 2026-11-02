"""T4 / AC2-6: real isolated RabbitMQ and HTTP-authorized process-local sockets.

These tests intentionally require RUN_RABBITMQ_INTEGRATION_TESTS=1 and an
explicit isolated .env.test. CI must provide those rather than permanently
skip this boundary. They use committed producer fixtures, not Notifications
database access, and make no Web/Android or latency acceptance claim.
"""

import asyncio
import json
import os
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import aio_pika
import pytest
from dotenv import dotenv_values

from app.core.config import RabbitMQSettings
from app.integrations import unread
from app.integrations.unread import RabbitMQUnreadConsumer
from app.modules.realtime.notification_feed import NotificationFeed
from tests.unread_support import (
    OTHER_USER,
    SERVER,
    USER,
    Harness,
    changed,
    checkpoint,
    wire,
)

EXCHANGE = "discordia.notifications.unread"
CHANGED = "notifications.unread.changed.v1"
CHECKPOINT = "notifications.unread.checkpoint.v1"
FAILED = "discordia.communications.unread.v1.failed"
pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        os.getenv("RUN_RABBITMQ_INTEGRATION_TESTS") != "1",
        reason="set RUN_RABBITMQ_INTEGRATION_TESTS=1 with isolated .env.test",
    ),
]


def isolated_settings():
    path = Path(os.environ["TEST_DATABASE_ENV_FILE"])
    assert path.name == ".env.test", "RabbitMQ integration requires explicit test configuration"
    values = dotenv_values(path)
    settings = RabbitMQSettings(
        host=values.get("RABBITMQ_HOST") or "127.0.0.1",
        port=int(values.get("RABBITMQ_PORT") or 5673),
        user=values["RABBITMQ_USER"],
        password=values["RABBITMQ_PASSWORD"],
        virtual_host=values.get("RABBITMQ_VIRTUAL_HOST") or "/",
    )
    assert settings.host in {"localhost", "127.0.0.1"}
    assert settings.port == 5673, "never connect these mutation tests to a development broker"
    return settings


@pytest.fixture
async def broker():
    settings = isolated_settings()
    connection = await aio_pika.connect_robust(
        host=settings.host,
        port=settings.port,
        login=settings.user,
        password=settings.password.get_secret_value(),
        virtualhost=settings.virtual_host,
    )
    channel = await connection.channel(publisher_confirms=True, on_return_raises=True)
    exchange = await channel.declare_exchange(EXCHANGE, aio_pika.ExchangeType.TOPIC, durable=True)
    try:
        yield settings, connection, channel, exchange
    finally:
        await channel.close()
        await connection.close()


@pytest.fixture
async def processes(broker):
    settings, _, _, _ = broker
    harnesses = [Harness(NotificationFeed), Harness(NotificationFeed)]
    consumers = [RabbitMQUnreadConsumer(settings, h.feed) for h in harnesses]
    try:
        for harness, consumer in zip(harnesses, consumers, strict=True):
            await harness.feed.start()
            await consumer.start()
            assert await consumer.is_ready()
        yield harnesses, consumers
    finally:
        for harness in harnesses:
            await harness.close()
        for consumer in consumers:
            await consumer.stop()


async def publish(exchange, event, routing_key=None):
    await exchange.publish(
        aio_pika.Message(body=wire(event), delivery_mode=aio_pika.DeliveryMode.PERSISTENT),
        routing_key=routing_key or event["type"],
        mandatory=True,
    )


async def test_same_publication_reaches_both_instances_and_all_eligible_sessions(broker, processes):
    harnesses, consumers = processes
    first, second = harnesses
    sockets = [first.socket(), first.socket(), second.socket()]
    denied = second.socket(OTHER_USER)
    second.authority.denied.add((str(OTHER_USER), str(SERVER)))
    for harness, socket in [(first, sockets[0]), (first, sockets[1]), (second, sockets[2])]:
        await harness.subscribe(socket)
    await second.feed.handle_control(
        denied,
        wire(
            {
                "type": "notification.subscribe.v1",
                "request_id": str(uuid4()),
                "generation": "1",
                "server_ids": [str(SERVER)],
            }
        ),
    )
    await denied.receive("error")
    assert consumers[0].queue_name != consumers[1].queue_name
    for consumer in consumers:
        prefix = "discordia.communications.unread.v1."
        assert consumer.queue_name.startswith(prefix)
        assert str(
            UUID(consumer.queue_name.removeprefix(prefix))
        ) == consumer.queue_name.removeprefix(prefix)
    await publish(broker[3], changed())
    for socket in sockets:
        frame = await socket.receive("invalidate")
        assert frame["server_id"] == str(SERVER) and frame["delivery_seq"] == "1"
        assert set(frame) == {"type", "subscription_id", "server_id", "delivery_seq"}
    assert not denied.of_type("invalidate")
    assert all(any("channel_id" in body for body in h.authority.calls) for h in harnesses)


async def test_user_scoped_read_is_isolated_across_processes(broker, processes):
    harnesses, _ = processes
    recipient = harnesses[0].socket()
    stranger = harnesses[1].socket(OTHER_USER)
    await harnesses[0].subscribe(recipient)
    await harnesses[1].subscribe(stranger)
    await publish(broker[3], changed("channel-read"))
    await recipient.receive("invalidate")
    # A later checkpoint acts as a serialized-consumer barrier on both processes.
    await publish(broker[3], checkpoint())
    await stranger.receive("heartbeat")
    assert not stranger.of_type("invalidate") and not stranger.of_type("recovery_required")


async def test_retry_preserves_consumer_order_then_delivers_checkpoint(broker, processes):
    harnesses, _ = processes
    harness = harnesses[0]
    socket = harness.socket()
    await harness.subscribe(socket)
    original = harness.feed.handle_event
    attempts = 0
    entered = asyncio.Event()

    async def retry_twice(event):
        nonlocal attempts
        attempts += 1
        entered.set()
        if attempts < 3:
            raise RuntimeError("local registration unavailable")
        await original(event)

    harness.feed.handle_event = retry_twice
    original_checkpoint = harness.feed.handle_checkpoint
    harness.feed.handle_checkpoint = AsyncMock(wraps=original_checkpoint)
    await publish(broker[3], changed())
    await publish(broker[3], checkpoint())
    await entered.wait()
    harness.feed.handle_checkpoint.assert_not_awaited()
    async with asyncio.timeout(5):
        await socket.receive("invalidate")
        heartbeat = await socket.receive("heartbeat")
    assert attempts == 3
    assert heartbeat["heartbeat_seq"] == "18"
    assert heartbeat["delivery_seq"] == "1"
    assert len(socket.of_type("invalidate")) == 1
    harness.feed.handle_checkpoint.assert_awaited_once()


@pytest.mark.parametrize("pending", ["registration", "retry"])
async def test_pending_registration_or_retry_keeps_fresh_heartbeat_unhealthy(
    broker, processes, monkeypatch, pending
):
    """V270-T2/I2 / AC4: fresh checkpoints cannot hide unregistered delivery."""
    harnesses, _ = processes
    harness = harnesses[0]
    socket = harness.socket()
    ready = await harness.subscribe(socket)
    entered, release, refreshed = asyncio.Event(), asyncio.Event(), asyncio.Event()
    original_event = harness.feed.handle_event
    original_checkpoint = harness.feed.handle_checkpoint
    attempts = 0

    async def register(event):
        nonlocal attempts
        attempts += 1
        if pending == "registration":
            entered.set()
            await release.wait()
        elif attempts == 1:
            raise RuntimeError("local registration unavailable")
        await original_event(event)

    async def observe_checkpoint(event):
        await original_checkpoint(event)
        if event["payload"]["heartbeat_seq"] == "19":
            refreshed.set()

    async def retry_sleep(delay):
        assert delay == 0.25
        entered.set()
        await release.wait()
        await asyncio.sleep(0)

    monkeypatch.setattr(harness.feed, "handle_event", register)
    monkeypatch.setattr(harness.feed, "handle_checkpoint", observe_checkpoint)
    if pending == "retry":
        adapter_asyncio = SimpleNamespace(**{name: getattr(asyncio, name) for name in dir(asyncio)})
        adapter_asyncio.sleep = retry_sleep
        monkeypatch.setattr(unread, "asyncio", adapter_asyncio)
    try:
        await publish(broker[3], checkpoint())
        first = await socket.receive("heartbeat")
        assert first["heartbeat_seq"] == "18" and first["healthy"] is True
        # Refresh immediately before holding registration. Staleness must not
        # make the expected unhealthy heartbeat pass for an unrelated reason.
        await publish(broker[3], checkpoint(sequence="19"))
        async with asyncio.timeout(2):
            await refreshed.wait()
        await publish(broker[3], changed())
        async with asyncio.timeout(2):
            await entered.wait()
        await publish(broker[3], checkpoint(sequence="20"))
        async with asyncio.timeout(3):
            heartbeat = await socket.receive("heartbeat")
        assert heartbeat["heartbeat_seq"] == "19"
        assert heartbeat["healthy"] is False
        assert heartbeat["delivery_seq"] == "0"
        assert not socket.of_type("invalidate")
        keep_receiving = await harness.feed.handle_control(
            socket,
            wire(
                {
                    "type": "notification.ack.v1",
                    "subscription_id": ready["subscription_id"],
                    "delivery_seq": "0",
                    "publisher_epoch": heartbeat["publisher_epoch"],
                    "heartbeat_seq": "19",
                }
            ),
        )
        assert keep_receiving is True
        assert not socket.closed
        release.set()
        assert (await socket.receive("invalidate"))["delivery_seq"] == "1"
        recovered = await socket.receive("heartbeat")
        assert recovered["heartbeat_seq"] == "20" and recovered["healthy"] is True
        assert attempts == (1 if pending == "registration" else 2)
    finally:
        release.set()


async def test_real_queue_has_reject_publish_bound_and_exact_bindings(broker):
    settings, _, _, exchange = broker
    feed = AsyncMock()
    entered, release = asyncio.Event(), asyncio.Event()

    async def hold_delivery(_event):
        entered.set()
        await release.wait()

    feed.handle_event.side_effect = hold_delivery
    consumer = RabbitMQUnreadConsumer(settings, feed)
    callback_done = asyncio.Event()
    original_callback = consumer._on_message

    async def observed_callback(message):
        try:
            await original_callback(message)
        finally:
            callback_done.set()

    consumer._on_message = observed_callback
    await consumer.start()
    # Redeclaring the owning queue with expected options fails if they differ;
    # RabbitMQ's passive response does not expose arguments or exclusivity.
    queue = await consumer._channel.declare_queue(
        consumer.queue_name,
        durable=False,
        exclusive=True,
        auto_delete=True,
        arguments={"x-max-length": 4096, "x-overflow": "reject-publish"},
    )
    try:
        # A robust channel caches passive declarations. Each observation needs
        # a fresh channel on the same connection that owns this exclusive queue.
        async with consumer._connection.channel() as observer:
            declaration = await observer.declare_queue(consumer.queue_name, passive=True)
            assert declaration.declaration_result.message_count == 0
            assert declaration.declaration_result.consumer_count == 1
        assert queue.exclusive is True and queue.auto_delete is True
        assert queue.arguments["x-max-length"] == 4096
        assert queue.arguments["x-overflow"] == "reject-publish"
        await publish(exchange, changed())
        async with asyncio.timeout(2):
            await entered.wait()
        assert feed.handle_event.await_count == 1
        unrelated = {**changed(), "type": "notifications.unread.changed.v2"}
        with pytest.raises(aio_pika.exceptions.DeliveryError):
            await publish(exchange, unrelated, routing_key=unrelated["type"])
        # Keep the sole consumer alive while its first delivery is unacknowledged.
        # Cancelling it would delete this auto-delete queue instead of filling it.
        for _ in range(4096):
            await publish(exchange, changed())
        with pytest.raises(aio_pika.exceptions.DeliveryError):
            await publish(exchange, changed())
        async with consumer._connection.channel() as observer:
            result = await observer.declare_queue(consumer.queue_name, passive=True)
            assert result.declaration_result.message_count == 4096
            assert result.declaration_result.consumer_count == 1
    finally:
        # Stop new deliveries, then let the intentionally blocked callback finish
        # its acknowledgement before closing the consumer's connection.
        await consumer._queue.cancel(consumer._consumer_tag)
        release.set()
        try:
            if entered.is_set():
                await asyncio.wait_for(callback_done.wait(), timeout=2)
        finally:
            await consumer.stop()


async def test_local_poison_dlq_contains_only_safe_metadata_and_consumer_continues(
    broker, processes, monkeypatch
):
    harnesses, _ = processes
    harness = harnesses[0]
    socket = harness.socket()
    ready = await harness.subscribe(socket)
    event = changed("channel-read")
    harness.feed.handle_event = AsyncMock(side_effect=RuntimeError("private event detail"))
    queue = await broker[2].declare_queue(
        FAILED,
        durable=True,
        arguments={"x-message-ttl": 7 * 24 * 60 * 60 * 1000},
    )
    await queue.purge()
    delays = []

    async def retry_sleep(delay):
        delays.append(delay)
        await asyncio.sleep(0.001)

    # Replace only this adapter's asyncio namespace; feed heartbeats stay real.
    adapter_asyncio = SimpleNamespace(**{name: getattr(asyncio, name) for name in dir(asyncio)})
    adapter_asyncio.sleep = retry_sleep
    monkeypatch.setattr(unread, "asyncio", adapter_asyncio)
    await publish(broker[3], event)
    recovery = await socket.receive("recovery_required")
    assert harness.feed.handle_event.await_count == 5
    assert delays == [0.25, 1, 4, 16]
    assert recovery.get("server_ids") == [str(SERVER)]
    await harness.feed.handle_control(
        socket,
        wire(
            {
                "type": "notification.ack.v1",
                "subscription_id": ready["subscription_id"],
                "delivery_seq": recovery["delivery_seq"],
            }
        ),
    )
    message = await queue.get(timeout=2)
    try:
        metadata = json.loads(message.body)
        assert set(metadata) == {"id", "type", "failure_code"}
        assert metadata["id"] == event["id"] and metadata["type"] == CHANGED
        assert "private event detail" not in message.body.decode()
        assert queue.durable is True
        assert queue.arguments["x-message-ttl"] == 7 * 24 * 60 * 60 * 1000
    finally:
        await message.ack()
    await publish(broker[3], checkpoint())
    heartbeat = await socket.receive("heartbeat")
    assert heartbeat["heartbeat_seq"] == "18"


@pytest.mark.parametrize("interruption", ["queue_deletion", "transport_close"])
async def test_queue_recreation_closes_existing_sockets_and_new_socket_baselines(
    broker, processes, monkeypatch, interruption
):
    """V270-T2/I2 / AC4,6: broker loss retires only the affected baseline."""
    harnesses, consumers = processes
    harness, consumer = harnesses[0], consumers[0]
    socket = harness.socket()
    ready = await harness.subscribe(socket)
    unaffected = harnesses[1].socket()
    await harnesses[1].subscribe(unaffected)
    closing, release_close = asyncio.Event(), asyncio.Event()
    original_close = socket.close

    async def hold_close(code=1000, reason=None):
        closing.set()
        await release_close.wait()
        await original_close(code=code, reason=reason)

    monkeypatch.setattr(socket, "close", hold_close)
    outage = None
    replacement = None
    try:
        if interruption == "queue_deletion":
            # Delete from the owning channel because the queue is exclusive.
            queue = await consumer._channel.declare_queue(consumer.queue_name, passive=True)
            await queue.delete(if_unused=False, if_empty=False)
        else:
            # Interrupt only this consumer's underlying AMQP connection. The
            # shared broker and the other process remain available.
            outage = asyncio.create_task(consumer._connection.transport.connection.close())
        async with asyncio.timeout(4):
            await closing.wait()
        assert await consumer.is_ready() is False
        assert await consumers[1].is_ready() is True
        assert not unaffected.closed
        release_close.set()
        async with asyncio.timeout(1):
            while not socket.closed:
                await asyncio.sleep(0.01)
        assert socket.closed == [1012]
        await consumer.stop()
        replacement = RabbitMQUnreadConsumer(broker[0], harness.feed)
        await replacement.start()
        assert await replacement.is_ready() is True
        assert replacement.queue_name != consumer.queue_name
        fresh = harness.socket(USER)
        new_ready = await harness.subscribe(fresh)
        assert new_ready["subscription_id"] != ready["subscription_id"]
        await publish(broker[3], changed())
        assert (await fresh.receive("invalidate"))["delivery_seq"] == "1"
        assert (await unaffected.receive("invalidate"))["delivery_seq"] == "1"
        assert not socket.of_type("invalidate")
        assert not fresh.closed and not unaffected.closed
    finally:
        release_close.set()
        if outage is not None:
            outage.cancel()
            await asyncio.gather(outage, return_exceptions=True)
        if replacement is not None:
            await replacement.stop()
