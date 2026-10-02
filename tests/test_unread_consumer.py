"""T4 / AC3-6: broker ACK barriers, bounded retries and safe local poison."""

import asyncio
import json
from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import UUID

import pytest

from app.core.config import RabbitMQSettings
from app.integrations import unread
from app.integrations.unread import RabbitMQUnreadConsumer
from tests.unread_support import changed, checkpoint, wire


class Incoming:
    def __init__(self, body, routing_key, trace):
        self.body = body
        self.routing_key = routing_key
        self.trace = trace
        self.acked = False
        self.reject = AsyncMock()
        self.nack = AsyncMock()

    async def ack(self, **_kwargs):
        if not self.acked:
            self.trace.append("ack")
            self.acked = True

    @asynccontextmanager
    async def process(self, **_kwargs):
        yield self
        await self.ack()


@pytest.fixture
async def consumer(monkeypatch):
    trace = []
    channel = AsyncMock()
    channel.is_closed = False
    connection = MagicMock()
    connection.is_closed = False
    connection.channel = AsyncMock(return_value=channel)
    connection.close = AsyncMock()
    queue = AsyncMock()
    queue.consume.return_value = "test-consumer-tag"
    channel.declare_queue.return_value = queue

    async def publish(message, *, routing_key, **_kwargs):
        trace.append(("dlq", routing_key, json.loads(message.body)))

    channel.default_exchange.publish = AsyncMock(side_effect=publish)
    monkeypatch.setattr("aio_pika.connect_robust", AsyncMock(return_value=connection))
    feed = AsyncMock()
    settings = RabbitMQSettings(host="127.0.0.1", port=5673, user="test", password="test-only")
    value = RabbitMQUnreadConsumer(settings, feed)
    await value.start()
    try:
        yield value, feed, trace, channel, queue
    finally:
        await value.stop()


def accelerate_retries(monkeypatch):
    delays = []

    async def sleep(delay):
        delays.append(delay)
        await asyncio.sleep(0)

    proxy = SimpleNamespace(**{name: getattr(asyncio, name) for name in dir(asyncio)})
    proxy.sleep = sleep
    monkeypatch.setattr(unread, "asyncio", proxy)
    return delays


async def test_topology_is_process_specific_bounded_and_serial(consumer):
    value, feed, _, channel, queue = consumer
    assert feed.consumer is value
    suffix = value.queue_name.removeprefix("discordia.communications.unread.v1.")
    assert str(UUID(suffix)) == suffix
    declarations = [
        {
            **call.kwargs,
            "name": call.kwargs.get("name", call.args[0] if call.args else None),
        }
        for call in channel.declare_queue.await_args_list
    ]
    local = next(options for options in declarations if options.get("name") == value.queue_name)
    assert local["exclusive"] is True and local["auto_delete"] is True
    assert local.get("durable", False) is False
    assert local["arguments"] == {"x-max-length": 4096, "x-overflow": "reject-publish"}
    dlq = next(
        options
        for options in declarations
        if options.get("name") == "discordia.communications.unread.v1.failed"
    )
    assert dlq["durable"] is True
    assert dlq["arguments"]["x-message-ttl"] == 604800000
    bindings = {call.kwargs["routing_key"] for call in queue.bind.await_args_list}
    assert bindings == {"notifications.unread.changed.v1", "notifications.unread.checkpoint.v1"}
    channel.set_qos.assert_awaited_once()
    prefetch = channel.set_qos.await_args.kwargs["prefetch_count"]
    assert 1 <= prefetch <= 4096
    assert await value.is_ready()


async def test_ack_follows_registration_for_every_recipient(consumer):
    value, feed, trace, _, _ = consumer
    entered, release = asyncio.Event(), asyncio.Event()

    async def register(event):
        assert event == changed()
        trace.append("register-start")
        entered.set()
        await release.wait()
        trace.append("registered-all")

    feed.handle_event.side_effect = register
    message = Incoming(wire(changed()), "notifications.unread.changed.v1", trace)
    task = asyncio.create_task(value._on_message(message))
    try:
        await entered.wait()
        assert not message.acked
        release.set()
        await task
        assert trace == ["register-start", "registered-all", "ack"]
    finally:
        release.set()
        await asyncio.gather(task, return_exceptions=True)


async def test_retry_does_not_ack_before_success_or_repeat_final_delivery(consumer, monkeypatch):
    value, feed, trace, _, _ = consumer
    delays = accelerate_retries(monkeypatch)
    feed.handle_event.side_effect = [RuntimeError("temporary"), RuntimeError("temporary"), None]
    message = Incoming(wire(changed()), "notifications.unread.changed.v1", trace)
    await value._on_message(message)
    assert feed.handle_event.await_count == 3
    assert delays == [0.25, 1]
    assert trace == ["ack"]
    feed.recover.assert_not_awaited()


async def test_fifth_failure_records_safe_poison_then_recovery_then_ack(consumer, monkeypatch):
    value, feed, trace, _, _ = consumer
    delays = accelerate_retries(monkeypatch)
    event = changed()
    feed.handle_event.side_effect = RuntimeError("private provider payload")

    async def recover(attributable, *, reason):
        assert attributable == event and reason == "source_gap"
        trace.append("recovery-registered")

    feed.recover.side_effect = recover
    message = Incoming(wire(event), event["type"], trace)
    await value._on_message(message)
    assert feed.handle_event.await_count == 5
    assert delays == [0.25, 1, 4, 16]
    assert trace[-2:] == ["recovery-registered", "ack"]
    tag, destination, metadata = trace[0]
    assert tag == "dlq" and destination == "discordia.communications.unread.v1.failed"
    assert set(metadata) == {"id", "type", "failure_code"}
    assert metadata["id"] == event["id"] and metadata["type"] == event["type"]
    assert "private provider payload" not in json.dumps(metadata)
    feed.handle_checkpoint.assert_not_awaited()


@pytest.mark.parametrize("raw", [b"not-json", b"x" * 4097])
async def test_unattributable_poison_uses_generic_all_scope_recovery(consumer, monkeypatch, raw):
    value, feed, trace, _, _ = consumer
    accelerate_retries(monkeypatch)
    message = Incoming(raw, "notifications.unread.changed.v1", trace)
    await value._on_message(message)
    feed.handle_event.assert_not_awaited()
    feed.recover.assert_awaited_once_with(None, reason="source_gap")
    assert message.acked
    assert "not-json" not in json.dumps(trace)
    metadata = next(item[2] for item in trace if isinstance(item, tuple) and item[0] == "dlq")
    assert set(metadata) <= {"id", "type", "failure_code"}


async def test_checkpoint_ack_follows_handling_and_does_not_call_change_dispatch(consumer):
    value, feed, trace, _, _ = consumer
    event = checkpoint()
    feed.handle_checkpoint.side_effect = lambda _: trace.append("checkpoint")
    await value._on_message(Incoming(wire(event), event["type"], trace))
    assert trace == ["checkpoint", "ack"]
    feed.handle_event.assert_not_awaited()


async def test_failed_terminal_recovery_cannot_ack_poison(consumer, monkeypatch):
    value, feed, trace, _, _ = consumer
    accelerate_retries(monkeypatch)
    feed.handle_event.side_effect = RuntimeError("temporary registration failure")
    feed.recover.side_effect = RuntimeError("recovery neither registered nor sockets closed")
    message = Incoming(wire(changed()), "notifications.unread.changed.v1", trace)
    with pytest.raises(RuntimeError):
        await value._on_message(message)
    assert not message.acked
