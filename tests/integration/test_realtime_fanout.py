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
from app.integrations.fanout import RabbitMQFanoutAdapter
from app.integrations.rabbitmq import RabbitMQRevocationConsumer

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
