"""Integration tests for transactional outbox publication against MongoDB and RabbitMQ."""

import json
import os
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock
from uuid import uuid4

import aio_pika
import pytest
from dotenv import dotenv_values
from pymongo.asynchronous.database import AsyncDatabase

from app.core.config import RabbitMQSettings
from app.db.migrations.runner import run_migrations
from app.integrations.rabbitmq import RabbitMQEventPublisher
from app.modules.messages import MessageService, SendMessageCommand
from app.modules.messages.direct_repository import DirectRepository
from app.modules.messages.direct_schemas import DirectSend
from app.modules.messages.outbox import OutboxProcessor
from app.modules.messages.schemas import DeleteMessageCommand, MessageMentionResult
from tests.mention_fixtures import recipient

pytest_plugins = ["tests.integration.test_mongodb"]

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        os.getenv("RUN_MONGODB_INTEGRATION_TESTS") != "1",
        reason="set RUN_MONGODB_INTEGRATION_TESTS=1 to use the isolated test database",
    ),
]


def _test_rabbitmq_settings() -> RabbitMQSettings:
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
        connection_timeout_seconds=float(
            values.get("RABBITMQ_CONNECTION_TIMEOUT_SECONDS", "2.0") or 2.0
        ),
        events_exchange="discordia.events",
    )


async def test_outbox_publishes_persisted_message_to_rabbitmq(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    client, database = runtime_database
    service = MessageService(database=database, client=client)
    rabbit_settings = _test_rabbitmq_settings()

    # Connect subscriber to RabbitMQ test queue bound to the events topic exchange
    connection = await aio_pika.connect_robust(
        host=rabbit_settings.host,
        port=rabbit_settings.port,
        login=rabbit_settings.user,
        password=rabbit_settings.password.get_secret_value(),
        virtualhost=rabbit_settings.virtual_host,
        timeout=rabbit_settings.connection_timeout_seconds,
    )

    channel = await connection.channel()
    exchange = await channel.declare_exchange(
        rabbit_settings.events_exchange,
        type=aio_pika.ExchangeType.TOPIC,
        durable=True,
    )
    queue = await channel.declare_queue(exclusive=True)
    await queue.bind(exchange, routing_key="communications.message_created.v1")

    publisher = RabbitMQEventPublisher(rabbit_settings)
    processor = OutboxProcessor(
        database=database,
        publisher=publisher,
        events_exchange=rabbit_settings.events_exchange,
    )

    server_id = uuid4()
    channel_id = uuid4()
    author_id = uuid4()
    client_message_id = uuid4()

    try:
        command = SendMessageCommand(
            server_id=server_id,
            channel_id=channel_id,
            author_id=author_id,
            client_message_id=client_message_id,
            content="Integration outbox event publication test",
        )
        message_result = await service.persist_channel_message(command)

        # 1. Assert document is initially pending in MongoDB outbox
        initial_outbox = await database.message_outbox.find_one(
            {"payload.message_id": message_result.id}
        )
        assert initial_outbox is not None
        assert initial_outbox["status"] == "pending"

        # 2. Process outbox event
        processed = await processor.process_one()
        assert processed is True

        # 3. Assert document status updated to published in MongoDB
        updated_outbox = await database.message_outbox.find_one({"_id": initial_outbox["_id"]})
        assert updated_outbox is not None
        assert updated_outbox["status"] == "published"
        assert updated_outbox["published_at"] is not None
        assert updated_outbox["purge_after"] is not None
        assert updated_outbox["lease_id"] is None
        assert updated_outbox["last_error_code"] is None

        # 4. Consume from RabbitMQ and assert envelope and payload
        message = await queue.get(timeout=5.0)
        assert message is not None
        await message.ack()

        event = json.loads(message.body.decode("utf-8"))
        assert event["id"] == str(initial_outbox["_id"])
        assert event["type"] == "communications.message_created.v1"
        assert "occurred_at" in event

        payload = event["payload"]
        assert payload["server_id"] == str(server_id)
        assert payload["channel_id"] == str(channel_id)
        assert payload["message_id"] == str(message_result.id)
        assert payload["author_id"] == str(author_id)
        assert payload["sequence"] == "1"
        assert "created_at" in payload
    finally:
        await database.message_outbox.delete_many({"channel_id": channel_id})
        await database.messages.delete_many({"channel_id": channel_id})
        await database.channel_streams.delete_one({"_id": channel_id})
        await queue.delete()
        await publisher.close()
        await connection.close()


async def test_real_rabbitmq_publishes_exact_moderator_deletion_fact(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    client, database = runtime_database
    service = MessageService(database=database, client=client)
    rabbit_settings = _test_rabbitmq_settings()
    connection = await aio_pika.connect_robust(
        host=rabbit_settings.host,
        port=rabbit_settings.port,
        login=rabbit_settings.user,
        password=rabbit_settings.password.get_secret_value(),
        virtualhost=rabbit_settings.virtual_host,
        timeout=rabbit_settings.connection_timeout_seconds,
    )
    channel = await connection.channel()
    exchange = await channel.declare_exchange(
        rabbit_settings.events_exchange,
        type=aio_pika.ExchangeType.TOPIC,
        durable=True,
    )
    queue = await channel.declare_queue(exclusive=True)
    event_type = "communications.message_deleted_by_moderator.v1"
    await queue.bind(exchange, routing_key=event_type)
    publisher = RabbitMQEventPublisher(rabbit_settings)
    processor = OutboxProcessor(database, publisher)
    server_id, channel_id, author_id, moderator_id = (uuid4() for _ in range(4))

    try:
        target = await service.persist_channel_message(
            SendMessageCommand(
                server_id=server_id,
                channel_id=channel_id,
                author_id=author_id,
                client_message_id=uuid4(),
                content="must not enter the audit event",
            )
        )
        verifier = SimpleNamespace(
            can_view_channel=AsyncMock(return_value=True),
            can_manage_messages=AsyncMock(return_value=True),
        )
        deleted = await service.delete_message(
            DeleteMessageCommand(
                channel_id=channel_id,
                message_id=target.id,
                requester_id=moderator_id,
            ),
            verifier,
        )
        await processor.process_batch(limit=10)

        delivery = await queue.get(timeout=5.0)
        await delivery.ack()
        event = json.loads(delivery.body)
        stored = await database.messages.find_one({"_id": target.id})
        assert event == {
            "id": str(stored["moderation_event_id"]),
            "type": event_type,
            "occurred_at": deleted.deleted_at.isoformat().replace("+00:00", "Z"),
            "payload": {
                "server_id": str(server_id),
                "channel_id": str(channel_id),
                "message_id": str(target.id),
                "actor_user_id": str(moderator_id),
                "target_user_id": str(author_id),
                "deleted_at": deleted.deleted_at.isoformat().replace("+00:00", "Z"),
            },
        }
        assert "content" not in event["payload"]
        await service.delete_message(
            DeleteMessageCommand(
                channel_id=channel_id,
                message_id=target.id,
                requester_id=moderator_id,
            ),
            verifier,
        )
        assert await processor.process_batch(limit=10) == 0
        assert await queue.get(timeout=0.2, fail=False) is None
    finally:
        await database.message_outbox.delete_many({"channel_id": channel_id})
        await database.messages.delete_many({"channel_id": channel_id})
        await database.channel_streams.delete_one({"_id": channel_id})
        await database.server_streams.delete_one({"_id": server_id})
        await queue.delete()
        await publisher.close()
        await connection.close()


async def test_outbox_publishes_mentions_event_to_rabbitmq(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    client, database = runtime_database
    service = MessageService(database=database, client=client)
    rabbit_settings = _test_rabbitmq_settings()

    connection = await aio_pika.connect_robust(
        host=rabbit_settings.host,
        port=rabbit_settings.port,
        login=rabbit_settings.user,
        password=rabbit_settings.password.get_secret_value(),
        virtualhost=rabbit_settings.virtual_host,
        timeout=rabbit_settings.connection_timeout_seconds,
    )

    channel = await connection.channel()
    exchange = await channel.declare_exchange(
        rabbit_settings.events_exchange,
        type=aio_pika.ExchangeType.TOPIC,
        durable=True,
    )
    mentions_queue = await channel.declare_queue(exclusive=True)
    await mentions_queue.bind(exchange, routing_key="communications.message_mentions_created.v1")

    publisher = RabbitMQEventPublisher(rabbit_settings)
    processor = OutboxProcessor(
        database=database,
        publisher=publisher,
        events_exchange=rabbit_settings.events_exchange,
    )

    server_id = uuid4()
    channel_id = uuid4()
    author_id = uuid4()
    target_user_id = uuid4()
    recipients = [recipient(target_user_id)]

    try:
        command = SendMessageCommand(
            server_id=server_id,
            channel_id=channel_id,
            author_id=author_id,
            client_message_id=uuid4(),
            content=f"Hey <@{target_user_id}>",
            mentions=[MessageMentionResult(kind="user", target_id=target_user_id)],
            recipients=recipients,
        )
        message_result = await service.persist_channel_message(command)

        # 1. Assert both message_created and message_mentions_created outbox rows exist
        outbox_count = await database.message_outbox.count_documents({"channel_id": channel_id})
        assert outbox_count == 2

        mentions_outbox = await database.message_outbox.find_one(
            {
                "channel_id": channel_id,
                "event_type": "communications.message_mentions_created.v1",
            }
        )
        assert mentions_outbox is not None
        assert mentions_outbox["status"] == "pending"
        assert mentions_outbox["payload"]["sequence"] == "1"
        assert mentions_outbox["payload"]["recipients"] == recipients

        # 2. Process outbox events
        processed = await processor.process_batch(limit=10)
        assert processed == 2

        # 3. Assert document status updated to published
        updated = await database.message_outbox.find_one({"_id": mentions_outbox["_id"]})
        assert updated is not None
        assert updated["status"] == "published"
        assert updated["published_at"] is not None

        # 4. Consume from RabbitMQ and assert envelope
        delivery = await mentions_queue.get(timeout=5.0)
        assert delivery is not None
        await delivery.ack()

        event = json.loads(delivery.body.decode("utf-8"))
        assert event["id"] == str(mentions_outbox["_id"])
        assert event["type"] == "communications.message_mentions_created.v1"
        assert "occurred_at" in event

        payload = event["payload"]
        assert payload["server_id"] == str(server_id)
        assert payload["channel_id"] == str(channel_id)
        assert payload["message_id"] == str(message_result.id)
        assert payload["sequence"] == "1"
        assert payload["recipients"] == [{k: str(v) for k, v in r.items()} for r in recipients]
    finally:
        await database.message_outbox.delete_many({"channel_id": channel_id})
        await database.messages.delete_many({"channel_id": channel_id})
        await database.channel_streams.delete_one({"_id": channel_id})
        await database.server_streams.delete_one({"_id": server_id})
        await mentions_queue.delete()
        await publisher.close()
        await connection.close()


async def test_real_rabbitmq_publishes_exact_content_free_direct_message_event(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
    migration_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    client, database = runtime_database
    _, migration = migration_database
    await run_migrations(migration)
    store = DirectRepository(database, client)
    rabbit_settings = _test_rabbitmq_settings()
    connection = await aio_pika.connect_robust(
        host=rabbit_settings.host,
        port=rabbit_settings.port,
        login=rabbit_settings.user,
        password=rabbit_settings.password.get_secret_value(),
        virtualhost=rabbit_settings.virtual_host,
        timeout=rabbit_settings.connection_timeout_seconds,
    )
    channel = await connection.channel()
    exchange = await channel.declare_exchange(
        rabbit_settings.events_exchange, type=aio_pika.ExchangeType.TOPIC, durable=True
    )
    event_type = "communications.direct_message_created.v1"
    # Mandatory routing requires a bound queue, as Notifications provides in production.
    queue = await channel.declare_queue(exclusive=True)
    await queue.bind(exchange, routing_key=event_type)
    publisher = RabbitMQEventPublisher(rabbit_settings)
    processor = OutboxProcessor(database, publisher)
    author, recipient_id = uuid4(), uuid4()
    command = DirectSend(
        type="dm.send.v1",
        recipient_id=recipient_id,
        client_message_id=uuid4(),
        content="must not enter the push event",
    )

    try:
        saved = await store.send(author, command)
        assert await store.send(author, command) == saved
        row = await database.message_outbox.find_one({"payload.message_id": saved.id})
        await processor.process_batch(limit=10)

        delivery = await queue.get(timeout=5.0)
        await delivery.ack()
        created_at = saved.created_at.isoformat().replace("+00:00", "Z")
        assert json.loads(delivery.body) == {
            "id": str(row["_id"]),
            "type": event_type,
            "occurred_at": created_at,
            "payload": {
                "conversation_id": str(saved.conversation_id),
                "message_id": str(saved.id),
                "author_id": str(author),
                "recipient_id": str(recipient_id),
                "sequence": "1",
                "created_at": created_at,
            },
        }
        assert b"must not enter" not in delivery.body
        assert str(command.client_message_id).encode() not in delivery.body
        published = await database.message_outbox.find_one({"_id": row["_id"]})
        assert published["status"] == "published" and published["purge_after"] is not None
        assert await database.message_outbox.count_documents({"payload.message_id": saved.id}) == 1
        assert await queue.get(timeout=0.2, fail=False) is None
    finally:
        await migration.message_outbox.delete_many({"payload.author_id": author})
        await migration.direct_messages.delete_many({"author_id": author})
        await migration.direct_conversations.delete_many({"participants": author})
        await queue.delete()
        await publisher.close()
        await connection.close()
