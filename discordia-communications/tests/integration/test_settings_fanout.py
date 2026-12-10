"""Verify durable per-instance settings delivery and loss recovery on real RabbitMQ."""

import asyncio
import json
import os
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import aio_pika
import pytest

from app.integrations.channel_access import ChannelAccessUnavailable
from app.integrations.rabbitmq import RabbitMQRevocationConsumer
from app.integrations.schemas import ServerNavigationAccessDecision
from app.modules.realtime.adapter import MemoryFanoutAdapter
from app.modules.realtime.manager import ConnectionManager
from app.modules.realtime.settings import SettingsSubscriptions
from tests.integration.test_realtime_fanout import _settings

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        os.getenv("RUN_RABBITMQ_INTEGRATION_TESTS") != "1", reason="requires isolated RabbitMQ"
    ),
]


class Socket:
    def __init__(self):
        self.frames = asyncio.Queue()
        self.closed = asyncio.Event()

    async def send_json(self, frame):
        await self.frames.put(frame)

    async def close(self, code):
        self.closed.set()


async def receive(socket):
    return await asyncio.wait_for(socket.frames.get(), 6)


@pytest.fixture
async def runtime():
    base = _settings()
    assert base.host == "127.0.0.1" and base.port == 5673
    base = base.model_copy(
        update={
            "events_exchange": f"discordia.settings.test.{uuid4()}",
            "events_queue_name": f"discordia.settings.failed.test.{uuid4()}",
        }
    )
    connection = await aio_pika.connect_robust(
        host=base.host,
        port=base.port,
        login=base.user,
        password=base.password.get_secret_value(),
        virtualhost=base.virtual_host,
    )
    channel = await connection.channel()
    exchange = await channel.declare_exchange(
        base.events_exchange, aio_pika.ExchangeType.TOPIC, durable=True
    )
    server, user, membership = uuid4(), uuid4(), uuid4()
    decision = ServerNavigationAccessDecision(
        allowed=True,
        server_id=str(server),
        membership_id=str(membership),
        access_version="1",
        settings_version="1",
    )
    instances = []
    for _ in range(2):
        manager = ConnectionManager(MemoryFanoutAdapter())
        verifier = SimpleNamespace(get_navigation_membership=AsyncMock(return_value=decision))
        manager.settings = SettingsSubscriptions(manager, verifier)
        settings = base.model_copy(
            update={"revocation_queue_name": f"discordia.settings.test.{uuid4()}"}
        )
        consumer = RabbitMQRevocationConsumer(settings, manager)
        await consumer.start()
        socket = Socket()
        manager.connect(socket, user, uuid4())
        await manager.settings.command(
            socket, {"type": "server.settings.subscribe.v1", "server_ids": [str(server)]}
        )
        assert (await receive(socket))["type"] == "server.settings.ready.v1"
        instances.append(
            SimpleNamespace(
                manager=manager,
                verifier=verifier,
                socket=socket,
                consumer=consumer,
                settings=settings,
            )
        )

    async def publish(revision, *, extra=None):
        event = {
            "id": str(uuid4()),
            "type": "servers.settings_changed.v1",
            "occurred_at": "2026-10-20T10:00:00Z",
            "payload": {"server_id": str(server), "settings_version": str(revision)},
        }
        if extra:
            event["payload"].update(extra)
        await exchange.publish(
            aio_pika.Message(
                body=json.dumps(event).encode(), delivery_mode=aio_pika.DeliveryMode.PERSISTENT
            ),
            routing_key=event["type"],
        )
        return event

    yield SimpleNamespace(
        instances=instances,
        publish=publish,
        server=server,
        decision=decision,
        channel=channel,
        base=base,
    )
    for instance in instances:
        await instance.consumer.stop()
        await instance.manager.close()
        queue = await channel.declare_queue(instance.settings.revocation_queue_name, durable=True)
        await queue.delete(if_unused=False, if_empty=False)
    failed = await channel.declare_queue(f"{base.events_queue_name}.failed", durable=True)
    await failed.delete(if_unused=False, if_empty=False)
    await exchange.delete()
    await connection.close()


async def test_each_instance_receives_same_event_with_retry_and_deduplication(runtime):
    r = runtime
    first, second = r.instances
    first.verifier.get_navigation_membership.side_effect = ChannelAccessUnavailable("private")
    await r.publish(2)
    assert (await receive(first.socket))["code"] == "delivery_unavailable"
    assert (await receive(second.socket))["settings_version"] == "2"
    first.verifier.get_navigation_membership.side_effect = None
    assert (await receive(first.socket))["settings_version"] == "2"
    # An old durable event cannot move either socket backwards.
    await r.publish(1)
    await r.publish(3)
    for instance in r.instances:
        assert (await receive(instance.socket))["settings_version"] == "3"
        assert instance.socket.frames.empty()


@pytest.mark.parametrize("loss", ["queue", "consumer", "connection"])
async def test_loss_closes_old_baseline_and_rebind_requires_fresh_ready(runtime, loss):
    r = runtime
    instance = r.instances[0]
    consumer = instance.consumer
    queue = await r.channel.declare_queue(instance.settings.revocation_queue_name, passive=True)
    if loss == "queue":
        await queue.delete(if_unused=False, if_empty=False)
    elif loss == "consumer":
        owned_queue = await consumer._channel.declare_queue(
            instance.settings.revocation_queue_name, passive=True
        )
        await owned_queue.cancel(consumer._consumer_tag)
    else:
        await consumer._connection.close()
    await asyncio.wait_for(instance.socket.closed.wait(), 6)
    assert not instance.manager.settings.scopes
    async with asyncio.timeout(8):
        while not await consumer.is_ready():
            await asyncio.sleep(0.1)
    socket = Socket()
    instance.manager.connect(socket, uuid4(), uuid4())
    await instance.manager.settings.command(
        socket, {"type": "server.settings.subscribe.v1", "server_ids": [str(r.server)]}
    )
    assert (await receive(socket))["type"] == "server.settings.ready.v1"
    await r.publish(4)
    assert (await receive(socket))["settings_version"] == "4"
    assert instance.socket.frames.empty()


async def test_poison_is_metadata_only_and_denial_retires_only_local_scope(runtime):
    r = runtime
    event = await r.publish(2, extra={"name": "must never be retained"})
    failed = await r.channel.declare_queue(f"{r.base.events_queue_name}.failed", passive=True)
    async with asyncio.timeout(6):
        while True:
            message = await failed.get(fail=False)
            if message is not None:
                break
            await asyncio.sleep(0.05)
    assert json.loads(message.body) == {
        "id": event["id"],
        "type": event["type"],
        "failure_code": "invalid_event",
    }
    await message.ack()
    first, second = r.instances
    first.verifier.get_navigation_membership.return_value = None
    await r.publish(3)
    assert (await receive(first.socket))["type"] == "server.settings.unavailable.v1"
    assert (await receive(second.socket))["settings_version"] == "3"
    assert not first.manager.settings.scopes
    assert not first.socket.closed.is_set()
