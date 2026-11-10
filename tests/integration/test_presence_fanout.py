"""Exercise per-instance presence hints against the isolated RabbitMQ broker."""

import asyncio
import os
from uuid import uuid4

import aio_pika
import pytest

from app.integrations.fanout import RabbitMQFanoutAdapter
from app.modules.realtime.manager import ConnectionManager
from app.modules.realtime.presence import PresenceCoordinator
from tests.integration.test_realtime_fanout import _settings
from tests.modules.presence.test_coordinator import Preferences, Store

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        os.getenv("RUN_RABBITMQ_INTEGRATION_TESTS") != "1", reason="requires isolated RabbitMQ"
    ),
]


class Socket:
    def __init__(self):
        self.frames = asyncio.Queue()

    async def send_json(self, value):
        await self.frames.put(value)

    async def close(self, code):
        pass


async def test_two_instances_reread_shared_presence_after_hint():
    settings = _settings()
    assert settings.host == "127.0.0.1" and settings.port == 5673
    user, subscription = uuid4(), uuid4()
    store, preferences = Store(), Preferences()
    preferences.values[user] = "automatic"
    connection = await aio_pika.connect_robust(
        host=settings.host,
        port=settings.port,
        login=settings.user,
        password=settings.password.get_secret_value(),
        virtualhost=settings.virtual_host,
    )
    channel = await connection.channel()
    instances = []
    try:
        for _ in range(2):
            manager = ConnectionManager(RabbitMQFanoutAdapter(settings))
            adapter = RabbitMQFanoutAdapter(settings, topic_prefix="presence.user")
            presence = PresenceCoordinator(manager, store, preferences, adapter, 300)
            manager.presence = presence
            await presence.start()
            socket = Socket()
            manager.connect(socket, uuid4(), uuid4())
            await presence.command(
                socket,
                {
                    "type": "presence.subscribe.v1",
                    "subscription_id": str(subscription),
                    "user_ids": [str(user)],
                },
            )
            assert (await asyncio.wait_for(socket.frames.get(), 3))["statuses"][0][
                "status"
            ] == "offline"
            instances.append((manager, presence, socket))
        async with asyncio.timeout(4):
            while not all(user in p.adapter._subscriptions for _, p, _ in instances):
                await asyncio.sleep(0.02)
        store.live[user] = True
        await instances[0][1].invalidate(user)
        for _, _, socket in instances:
            frame = await asyncio.wait_for(socket.frames.get(), 4)
            assert frame["type"] == "presence.changed.v1"
            assert frame["statuses"][0]["status"] == "online"
    finally:
        for manager, _, _ in instances:
            await manager.close()
        exchange = await channel.get_exchange(settings.fanout_exchange)
        await exchange.delete()
        await connection.close()


async def test_preference_event_reaches_each_instance_and_rereads_users():
    import json

    from app.integrations.rabbitmq import RabbitMQRevocationConsumer

    base = _settings()
    assert base.host == "127.0.0.1" and base.port == 5673
    base = base.model_copy(
        update={
            "events_exchange": f"discordia.presence.test.{uuid4()}",
            "events_queue_name": f"discordia.presence.failed.{uuid4()}",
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
    user, store, preferences = uuid4(), Store(), Preferences()
    preferences.values[user], store.live[user] = "automatic", True
    instances = []
    try:
        for _ in range(2):
            manager = ConnectionManager(RabbitMQFanoutAdapter(base))
            presence = PresenceCoordinator(
                manager,
                store,
                preferences,
                RabbitMQFanoutAdapter(base, topic_prefix="presence.user"),
                300,
            )
            manager.presence = presence
            await presence.start()
            settings = base.model_copy(
                update={"revocation_queue_name": f"discordia.presence.test.{uuid4()}"}
            )
            consumer = RabbitMQRevocationConsumer(settings, manager)
            await consumer.start()
            socket = Socket()
            manager.connect(socket, uuid4(), uuid4())
            await presence.command(
                socket,
                {
                    "type": "presence.subscribe.v1",
                    "subscription_id": str(uuid4()),
                    "user_ids": [str(user)],
                },
            )
            assert (await asyncio.wait_for(socket.frames.get(), 3))["statuses"][0][
                "status"
            ] == "online"
            instances.append((manager, consumer, socket, settings))
        preferences.values[user] = "invisible"
        event = {
            "id": str(uuid4()),
            "type": "users.activity_preference_changed.v1",
            "occurred_at": "2026-11-09T00:00:00Z",
            "payload": {
                "user_id": str(user),
                "activity_preference": "invisible",
                "activity_preference_version": "2",
            },
        }
        await exchange.publish(
            aio_pika.Message(
                body=json.dumps(event).encode(), delivery_mode=aio_pika.DeliveryMode.PERSISTENT
            ),
            routing_key=event["type"],
        )
        for _, _, socket, _ in instances:
            frame = await asyncio.wait_for(socket.frames.get(), 4)
            assert frame["statuses"][0]["status"] == "offline"
    finally:
        for manager, consumer, _, settings in instances:
            await consumer.stop()
            await manager.close()
            queue = await channel.declare_queue(settings.revocation_queue_name, durable=True)
            await queue.delete(if_unused=False, if_empty=False)
        failed = await channel.declare_queue(f"{base.events_queue_name}.failed", durable=True)
        await failed.delete(if_unused=False, if_empty=False)
        await exchange.delete()
        fanout = await channel.get_exchange(base.fanout_exchange)
        await fanout.delete()
        await connection.close()
