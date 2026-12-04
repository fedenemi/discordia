"""Verify that RabbitMQ copies one live event to two Communications adapters."""

import asyncio
import json
import os
from pathlib import Path
from uuid import UUID, uuid4

import aio_pika
import pytest
from dotenv import dotenv_values

from app.core.config import RabbitMQSettings
from app.core.request_context import bound_request_id, current_request_id, start_shared_task
from app.integrations.fanout import RabbitMQFanoutAdapter
from app.integrations.rabbitmq import RabbitMQRevocationConsumer
from app.modules.realtime.adapter import MemoryFanoutAdapter
from app.modules.realtime.manager import ConnectionManager

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        os.getenv("RUN_RABBITMQ_INTEGRATION_TESTS") != "1",
        reason="set RUN_RABBITMQ_INTEGRATION_TESTS=1 to use isolated RabbitMQ",
    ),
]


def _settings() -> RabbitMQSettings:
    """Load the same isolated broker identity used by Infra integration tests."""
    env_path = Path(os.getenv("TEST_DATABASE_ENV_FILE", "../discordia-infra/.env.test"))
    values = dotenv_values(env_path)
    return RabbitMQSettings(
        host=values.get("RABBITMQ_HOST", "127.0.0.1") or "127.0.0.1",
        port=int(values.get("RABBITMQ_PORT", "5673") or 5673),
        user=values.get("RABBITMQ_USER", "discordia_notifications_test")
        or "discordia_notifications_test",
        password=values.get("RABBITMQ_PASSWORD", "replace-with-a-rabbitmq-test-password")
        or "replace-with-a-rabbitmq-test-password",
        virtual_host=values.get("RABBITMQ_VIRTUAL_HOST", "/") or "/",
        fanout_exchange=f"discordia.realtime.test.{uuid4()}",
    )


def _permission_event(user_id: UUID, server_id: UUID) -> bytes:
    """Serialize the complete DIS-216 invalidation contract."""
    return json.dumps(
        {
            "id": str(uuid4()),
            "type": "servers.permissions_changed.v1",
            "occurred_at": "2026-10-06T12:00:00Z",
            "payload": {
                "server_id": str(server_id),
                "user_id": str(user_id),
                "membership_id": str(uuid4()),
                "access_version": 2,
                "permissions": ["send_messages", "speak"],
                "restricted": True,
                "effective_until": "2026-10-06T12:30:00Z",
                "actor_id": str(uuid4()),
                "changed_at": "2026-10-06T12:00:00Z",
            },
        }
    ).encode()


async def test_two_process_adapters_receive_the_same_channel_event() -> None:
    """Prove the broker copies, rather than load-balances, a channel event."""
    settings = _settings()
    first = RabbitMQFanoutAdapter(settings)
    second = RabbitMQFanoutAdapter(settings)
    channel_id = uuid4()
    await first.prepare_subscription(channel_id)
    await second.prepare_subscription(channel_id)
    first_messages = first.subscribe(channel_id)
    second_messages = second.subscribe(channel_id)

    async def receive_one(messages):
        return await anext(messages)

    first_task = asyncio.create_task(receive_one(first_messages))
    second_task = asyncio.create_task(receive_one(second_messages))
    try:
        await asyncio.sleep(0)
        await first.publish(channel_id, '{"type":"message_created"}')
        assert await asyncio.wait_for(first_task, timeout=5) == '{"type":"message_created"}'
        assert await asyncio.wait_for(second_task, timeout=5) == '{"type":"message_created"}'
    finally:
        await first_messages.aclose()
        await second_messages.aclose()
        await first.close()
        await second.close()


async def test_live_event_carries_the_publishing_request_id_to_the_receiving_process() -> None:
    """Prove the AMQP correlation_id survives the broker and rebinds the receiving listener."""
    settings = _settings()
    publisher = RabbitMQFanoutAdapter(settings)
    receiver = RabbitMQFanoutAdapter(settings)
    channel_id = uuid4()
    await receiver.prepare_subscription(channel_id)
    events = receiver.subscribe(channel_id)

    async def receive_two() -> list[tuple[str, str | None]]:
        seen: list[tuple[str, str | None]] = []
        async for body in events:
            seen.append((body, current_request_id()))
            if len(seen) == 2:
                break
        return seen

    listener = start_shared_task(receive_two())
    try:
        await asyncio.sleep(0)
        with bound_request_id("kong-request-0001"):
            await publisher.publish(channel_id, '{"n":1}')
        await publisher.publish(channel_id, '{"n":2}')
        assert await asyncio.wait_for(listener, timeout=5) == [
            ('{"n":1}', "kong-request-0001"),
            ('{"n":2}', None),
        ]
    finally:
        await events.aclose()
        await publisher.close()
        await receiver.close()


async def test_revocation_waits_in_durable_instance_queue_during_disconnect() -> None:
    """Prove an instance receives a revocation published while its consumer is down."""
    base = _settings()
    queue_name = f"discordia.communications.revocations.test.{uuid4()}"
    exchange_name = f"discordia.events.test.{uuid4()}"
    settings = base.model_copy(
        update={
            "events_exchange": exchange_name,
            "revocation_queue_name": queue_name,
        }
    )
    received = asyncio.Event()
    user_id = uuid4()
    session_id = uuid4()

    class RecordingHandler:
        def settings_consumer_bound(self, bound):
            pass

        async def handle_settings_queue_loss(self):
            pass

        async def handle_membership_revocation(self, event_user_id: UUID) -> None:
            raise AssertionError(f"unexpected membership event for {event_user_id}")

        async def handle_session_revocation(
            self, event_user_id: UUID, event_session_id: UUID
        ) -> None:
            assert event_user_id == user_id
            assert event_session_id == session_id
            received.set()

    handler = RecordingHandler()
    consumer = RabbitMQRevocationConsumer(settings, handler)
    await consumer.start()
    await consumer.stop()

    connection = await aio_pika.connect_robust(
        host=settings.host,
        port=settings.port,
        login=settings.user,
        password=settings.password.get_secret_value(),
        virtualhost=settings.virtual_host,
    )
    channel = await connection.channel()
    exchange = await channel.declare_exchange(
        exchange_name,
        aio_pika.ExchangeType.TOPIC,
        durable=True,
    )
    body = json.dumps(
        {"payload": {"user_id": str(user_id), "session_id": str(session_id)}}
    ).encode()
    await exchange.publish(
        aio_pika.Message(body=body, delivery_mode=aio_pika.DeliveryMode.PERSISTENT),
        routing_key="users.session_revoked.v1",
    )

    restarted = RabbitMQRevocationConsumer(settings, handler)
    try:
        await restarted.start()
        await asyncio.wait_for(received.wait(), timeout=5)
    finally:
        await restarted.stop()
        cleanup_connection = await aio_pika.connect_robust(
            host=settings.host,
            port=settings.port,
            login=settings.user,
            password=settings.password.get_secret_value(),
            virtualhost=settings.virtual_host,
        )
        cleanup_channel = await cleanup_connection.channel()
        queue = await cleanup_channel.declare_queue(queue_name, passive=True)
        await queue.delete()
        await cleanup_channel.close()
        await cleanup_connection.close()
        await channel.close()
        await connection.close()


async def test_permission_invalidation_reaches_each_durable_instance_queue() -> None:
    """Repeated real deliveries revalidate each process without closing sockets."""
    base = _settings()
    exchange_name = f"discordia.events.test.{uuid4()}"
    first_queue = f"discordia.communications.permissions.first.{uuid4()}"
    second_queue = f"discordia.communications.permissions.second.{uuid4()}"
    first_settings = base.model_copy(
        update={"events_exchange": exchange_name, "revocation_queue_name": first_queue}
    )
    second_settings = base.model_copy(
        update={"events_exchange": exchange_name, "revocation_queue_name": second_queue}
    )
    user_id, server_id = uuid4(), uuid4()

    class Socket:
        closed = False

    class RecordingVoice:
        def __init__(self) -> None:
            self.received: asyncio.Queue[tuple[UUID, UUID]] = asyncio.Queue()

        async def revalidate_user(self, event_user_id: UUID, event_server_id: UUID) -> None:
            await self.received.put((event_user_id, event_server_id))

        async def revalidate_server(self, event_server_id: UUID) -> None:
            # This case asserts user-mute delivery; navigation has its own broker case.
            assert event_server_id == server_id

    def process():
        manager = ConnectionManager(MemoryFanoutAdapter())
        voice = RecordingVoice()
        manager.voice = voice
        socket = Socket()
        manager.connect(socket, user_id, uuid4())
        return manager, voice, socket

    first_manager, first_voice, first_socket = process()
    second_manager, second_voice, second_socket = process()
    first = RabbitMQRevocationConsumer(first_settings, first_manager)
    second = RabbitMQRevocationConsumer(second_settings, second_manager)
    restarted = None
    connection = None
    channel = None
    try:
        await first.start()
        await second.start()
        await second.stop()

        connection = await aio_pika.connect_robust(
            host=base.host,
            port=base.port,
            login=base.user,
            password=base.password.get_secret_value(),
            virtualhost=base.virtual_host,
        )
        channel = await connection.channel()
        exchange = await channel.declare_exchange(
            exchange_name,
            aio_pika.ExchangeType.TOPIC,
            durable=True,
        )
        repeated_event = _permission_event(user_id, server_id)
        for _ in range(2):
            await exchange.publish(
                aio_pika.Message(
                    body=repeated_event,
                    delivery_mode=aio_pika.DeliveryMode.PERSISTENT,
                ),
                routing_key="servers.permissions_changed.v1",
            )

        for _ in range(2):
            assert await asyncio.wait_for(first_voice.received.get(), timeout=5) == (
                user_id,
                server_id,
            )
        assert second_voice.received.empty()
        restarted = RabbitMQRevocationConsumer(second_settings, second_manager)
        await restarted.start()
        for _ in range(2):
            assert await asyncio.wait_for(second_voice.received.get(), timeout=5) == (
                user_id,
                server_id,
            )

        await exchange.publish(
            aio_pika.Message(
                body=_permission_event(user_id, server_id),
                delivery_mode=aio_pika.DeliveryMode.PERSISTENT,
            ),
            routing_key="servers.permissions_changed.v1",
        )
        assert await asyncio.wait_for(first_voice.received.get(), timeout=5) == (
            user_id,
            server_id,
        )
        assert await asyncio.wait_for(second_voice.received.get(), timeout=5) == (
            user_id,
            server_id,
        )
        assert first_manager.identity_for(first_socket) is not None
        assert second_manager.identity_for(second_socket) is not None
        assert not first_socket.closed and not second_socket.closed
    finally:
        await first.stop()
        if restarted is not None:
            await restarted.stop()
        else:
            await second.stop()
        cleanup_connection = await aio_pika.connect_robust(
            host=base.host,
            port=base.port,
            login=base.user,
            password=base.password.get_secret_value(),
            virtualhost=base.virtual_host,
        )
        cleanup_channel = await cleanup_connection.channel()
        for queue_name in (first_queue, second_queue):
            queue = await cleanup_channel.declare_queue(queue_name, passive=True)
            await queue.delete()
        await cleanup_channel.close()
        await cleanup_connection.close()
        if channel is not None:
            await channel.close()
        if connection is not None:
            await connection.close()


async def test_server_suspension_waits_in_durable_instance_queue_during_disconnect() -> None:
    """Prove a queued Servers suspension reaches a restarted local consumer once."""
    base = _settings()
    queue_name = f"discordia.communications.revocations.test.{uuid4()}"
    exchange_name = f"discordia.events.test.{uuid4()}"
    settings = base.model_copy(
        update={
            "events_exchange": exchange_name,
            "revocation_queue_name": queue_name,
        }
    )
    received = asyncio.Event()
    server_id = uuid4()
    actor_user_id = uuid4()

    class RecordingHandler:
        def settings_consumer_bound(self, bound):
            pass

        async def handle_settings_queue_loss(self):
            pass

        async def handle_membership_revocation(self, event_user_id: UUID) -> None:
            raise AssertionError(f"unexpected membership event for {event_user_id}")

        async def handle_session_revocation(
            self, event_user_id: UUID, event_session_id: UUID
        ) -> None:
            raise AssertionError(f"unexpected session event for {event_user_id}")

        async def handle_channel_deletion(
            self, channel_id: UUID, event_server_id: UUID, deletion_event_id: UUID
        ) -> None:
            raise AssertionError(f"unexpected channel event for {channel_id}")

        async def handle_server_access_changed(
            self, event_server_id: UUID, *, suspended: bool, access_version: int
        ) -> None:
            assert event_server_id == server_id
            assert suspended is True
            assert access_version == 3
            received.set()

    consumer = RabbitMQRevocationConsumer(settings, RecordingHandler())
    await consumer.start()
    await consumer.stop()

    connection = await aio_pika.connect_robust(
        host=settings.host,
        port=settings.port,
        login=settings.user,
        password=settings.password.get_secret_value(),
        virtualhost=settings.virtual_host,
    )
    channel = await connection.channel()
    exchange = await channel.declare_exchange(
        exchange_name,
        aio_pika.ExchangeType.TOPIC,
        durable=True,
    )
    body = json.dumps(
        {
            "id": str(uuid4()),
            "type": "servers.access_changed.v1",
            "occurred_at": "2026-10-05T12:00:00Z",
            "payload": {
                "server_id": str(server_id),
                "access_version": 3,
                "suspended": True,
                "actor_user_id": str(actor_user_id),
                "acted_at": "2026-10-05T12:00:00Z",
            },
        }
    ).encode()
    await exchange.publish(
        aio_pika.Message(body=body, delivery_mode=aio_pika.DeliveryMode.PERSISTENT),
        routing_key="servers.access_changed.v1",
    )

    restarted = RabbitMQRevocationConsumer(settings, RecordingHandler())
    try:
        await restarted.start()
        await asyncio.wait_for(received.wait(), timeout=5)
    finally:
        await restarted.stop()
        cleanup_connection = await aio_pika.connect_robust(
            host=settings.host,
            port=settings.port,
            login=settings.user,
            password=settings.password.get_secret_value(),
            virtualhost=settings.virtual_host,
        )
        cleanup_channel = await cleanup_connection.channel()
        queue = await cleanup_channel.declare_queue(queue_name, passive=True)
        await queue.delete()
        await cleanup_channel.close()
        await cleanup_connection.close()
        await channel.close()
        await connection.close()
