import json
import os
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import aio_pika
import pytest
from dotenv import dotenv_values
from sqlalchemy import delete, insert
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.config import RabbitMqSettings
from app.db.session import create_session_factory
from app.integrations.rabbitmq import EVENTS_EXCHANGE, RabbitMqRecoveryEventPublisher
from app.modules.identity.models import IdentityOutbox, User
from app.modules.identity.recovery.publisher import RecoveryPublisherWorker, SerializedRecoveryEvent
from app.modules.identity.recovery.publisher_repository import (
    SqlAlchemyRecoveryPublicationRepository,
)
from app.modules.identity.recovery.service import RECOVERY_EVENT_TYPE


def rabbitmq_settings() -> RabbitMqSettings:
    """Load disposable broker credentials without placing them in pytest output."""
    if os.getenv("RUN_RABBITMQ_INTEGRATION_TESTS") != "1":
        pytest.skip("set RUN_RABBITMQ_INTEGRATION_TESTS=1 to use isolated RabbitMQ")
    env_file = Path(os.getenv("RABBITMQ_TEST_ENV_FILE", "../discordia-infra/.env.test"))
    values = dotenv_values(env_file) if env_file.exists() else {}

    def value(name: str, default: str = "") -> str:
        return os.getenv(name) or str(values.get(name, default))

    return RabbitMqSettings(
        host=value("RABBITMQ_HOST", "127.0.0.1"),
        port=int(value("RABBITMQ_PORT", "5673")),
        user=value("RABBITMQ_USER"),
        password=value("RABBITMQ_PASSWORD"),
        virtual_host=value("RABBITMQ_VIRTUAL_HOST", "/"),
    )


@pytest.mark.integration
async def test_real_rabbitmq_confirms_and_routes_persistent_recovery_event() -> None:
    settings = rabbitmq_settings()
    connection = await aio_pika.connect(**settings.connection_parameters)
    channel = await connection.channel()
    exchange = await channel.declare_exchange(
        EVENTS_EXCHANGE,
        aio_pika.ExchangeType.TOPIC,
        durable=True,
    )
    queue = await channel.declare_queue(exclusive=True, auto_delete=True)
    await queue.bind(exchange, "users.password_recovery_requested.v1")
    event = SerializedRecoveryEvent(
        event_id=UUID("00000000-0000-4000-8000-000000000201"),
        event_type="users.password_recovery_requested.v1",
        occurred_at=datetime(2026, 9, 17, 12, 0, tzinfo=UTC),
        body=b'{"protected":"event"}',
    )
    publisher = RabbitMqRecoveryEventPublisher(settings)
    try:
        await publisher.publish(event)
        message = await queue.get(timeout=2)

        assert message.body == event.body
        assert message.message_id == str(event.event_id)
        assert message.type == event.event_type
        assert message.delivery_mode == aio_pika.DeliveryMode.PERSISTENT
        await message.ack()
    finally:
        await publisher.close()
        await connection.close()


@pytest.mark.integration
async def test_real_outbox_worker_publishes_notifications_contract(
    runtime_engine: AsyncEngine,
) -> None:
    settings = rabbitmq_settings()
    connection = await aio_pika.connect(**settings.connection_parameters)
    channel = await connection.channel()
    exchange = await channel.declare_exchange(
        EVENTS_EXCHANGE,
        aio_pika.ExchangeType.TOPIC,
        durable=True,
    )
    queue = await channel.declare_queue(exclusive=True, auto_delete=True)
    await queue.bind(exchange, RECOVERY_EVENT_TYPE)
    user_id, event_id, reset_id = uuid4(), uuid4(), uuid4()
    now = datetime.now(UTC)
    expires_at = now + timedelta(hours=1)
    async with runtime_engine.begin() as database:
        await database.execute(
            insert(User).values(
                id=user_id,
                email=f"{user_id}@example.com",
                password_hash="encoded-password-hash",
                status="active",
            )
        )
        await database.execute(
            insert(IdentityOutbox).values(
                id=event_id,
                user_id=user_id,
                event_type=RECOVERY_EVENT_TYPE,
                payload={
                    "reset_id": str(reset_id),
                    "expires_at": expires_at.isoformat(),
                    "protected_envelope": {
                        "version": 1,
                        "nonce": "AQIDBAUGBwgJCgsM",
                    },
                },
                encrypted_payload=bytes(range(32)),
                encryption_key_id="recovery-key-v1",
                created_at=now,
                expires_at=expires_at,
                available_at=now,
            )
        )

    publisher = RabbitMqRecoveryEventPublisher(settings)
    worker = RecoveryPublisherWorker(
        repository=SqlAlchemyRecoveryPublicationRepository(create_session_factory(runtime_engine)),
        event_publisher=publisher,
        batch_size=1,
        poll_interval_seconds=1,
    )
    try:
        assert await worker.run_once() == 1
        message = await queue.get(timeout=2)
        document = json.loads(message.body)
        assert document["id"] == str(event_id)
        assert document["type"] == RECOVERY_EVENT_TYPE
        assert document["payload"]["user_id"] == str(user_id)
        assert document["payload"]["reset_id"] == str(reset_id)
        assert document["payload"]["protected_envelope"]["key_id"] == "recovery-key-v1"
        await message.ack()

        async with create_session_factory(runtime_engine)() as session:
            row = await session.get(IdentityOutbox, event_id)
        assert row is not None and row.published_at is not None
        assert row.encrypted_payload is None
    finally:
        await publisher.close()
        await connection.close()
        async with runtime_engine.begin() as database:
            await database.execute(delete(IdentityOutbox).where(IdentityOutbox.user_id == user_id))
            await database.execute(delete(User).where(User.id == user_id))
