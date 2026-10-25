"""Exercise both permission payloads through durable per-instance test queues."""

import asyncio
import json
import os
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import aio_pika
import pytest

from app.integrations.rabbitmq import RabbitMQRevocationConsumer
from app.integrations.schemas import ServerNavigationAccessDecision
from app.modules.realtime.adapter import MemoryFanoutAdapter
from app.modules.realtime.manager import ConnectionManager
from app.modules.realtime.navigation import NavigationWatches
from tests.integration.test_realtime_fanout import _permission_event, _settings

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        os.getenv("RUN_RABBITMQ_INTEGRATION_TESTS") != "1",
        reason="requires isolated RabbitMQ",
    ),
]


class Socket:
    def __init__(self):
        self.frames = asyncio.Queue()

    async def send_json(self, frame):
        await self.frames.put(frame)

    async def close(self, code):
        pass


async def test_navigation_role_and_mute_hints_reach_both_durable_instances():
    """A disconnected instance retains role changes; duplicate notices do not resend.

    Real broker delivery enters the production consumer and watch coordinator.
    Admission uses a controlled authority boundary here; actual Gateway and client
    behavior require the separate system acceptance run.
    """
    base = _settings()
    assert base.host == "127.0.0.1" and 1024 <= base.port <= 65535 and base.port != 5672
    server, user, membership = uuid4(), uuid4(), uuid4()
    decision = ServerNavigationAccessDecision(
        allowed=True, server_id=str(server), membership_id=str(membership), access_version="1"
    )
    exchange_name = f"discordia.events.test.{uuid4()}"
    consumers, sockets, voices, queues = [], [], [], []
    for _ in range(2):
        manager = ConnectionManager(MemoryFanoutAdapter())
        verifier = SimpleNamespace(get_navigation_membership=AsyncMock(return_value=decision))
        manager.navigation = NavigationWatches(manager, verifier)
        manager.voice = SimpleNamespace(revalidate_user=AsyncMock(), revalidate_server=AsyncMock())
        socket = Socket()
        manager.connect(socket, user, uuid4())
        await manager.navigation.command(
            socket, {"type": "server.navigation.subscribe.v1", "server_id": str(server)}
        )
        assert (await socket.frames.get())["type"] == "server.navigation.ready.v1"
        queue = f"discordia.navigation.test.{uuid4()}"
        settings = base.model_copy(
            update={"events_exchange": exchange_name, "revocation_queue_name": queue}
        )
        consumers.append(RabbitMQRevocationConsumer(settings, manager))
        sockets.append(socket)
        voices.append(manager.voice)
        queues.append(queue)
    connection = await aio_pika.connect_robust(
        host=base.host,
        port=base.port,
        login=base.user,
        password=base.password.get_secret_value(),
        virtualhost=base.virtual_host,
    )
    channel = await connection.channel()
    exchange = await channel.declare_exchange(
        exchange_name, aio_pika.ExchangeType.TOPIC, durable=True
    )
    try:
        for consumer in consumers:
            await consumer.start()
        await consumers[1].stop()
        role = json.loads(_permission_event(user, server))
        for field in ["user_id", "membership_id", "permissions", "restricted", "effective_until"]:
            role["payload"].pop(field)
        await exchange.publish(
            aio_pika.Message(
                body=json.dumps(role).encode(), delivery_mode=aio_pika.DeliveryMode.PERSISTENT
            ),
            routing_key="servers.permissions_changed.v1",
        )
        assert (await asyncio.wait_for(sockets[0].frames.get(), 5))["access_version"] == "2"
        assert sockets[1].frames.empty()
        await consumers[1].start()
        assert (await asyncio.wait_for(sockets[1].frames.get(), 5))["access_version"] == "2"
        mute = json.loads(_permission_event(user, server))
        mute["payload"]["access_version"] = 3
        for body in [role, mute]:
            await exchange.publish(
                aio_pika.Message(body=json.dumps(body).encode()),
                routing_key="servers.permissions_changed.v1",
            )
        for socket, voice in zip(sockets, voices, strict=True):
            frame = await asyncio.wait_for(socket.frames.get(), 5)
            assert frame == {
                "type": "server.navigation.invalidated.v1",
                "server_id": str(server),
                "access_version": "3",
            }
            assert socket.frames.empty()
            voice.revalidate_user.assert_awaited_once_with(user, server)
    finally:
        for consumer in consumers:
            await consumer.stop()
        for name in queues:
            queue = await channel.declare_queue(name, passive=True)
            await queue.delete()
        await exchange.delete()
        await channel.close()
        await connection.close()
