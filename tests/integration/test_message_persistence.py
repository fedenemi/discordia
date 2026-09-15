"""Integration tests for MessageService against an isolated MongoDB replica set."""

import os
from typing import Any
from uuid import uuid4

import pytest
from pymongo.asynchronous.database import AsyncDatabase

from app.modules.messages import (
    ChannelStreamFencedError,
    MessageService,
    SendMessageCommand,
)
from tests.integration.test_mongodb import _stream_document, _utc_now_millis

pytest_plugins = ["tests.integration.test_mongodb"]

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        os.getenv("RUN_MONGODB_INTEGRATION_TESTS") != "1",
        reason="set RUN_MONGODB_INTEGRATION_TESTS=1 to use the isolated test database",
    ),
]


async def test_message_service_persists_message_stream_and_outbox(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    client, database = runtime_database
    service = MessageService(database=database, client=client)

    server_id = uuid4()
    channel_id = uuid4()
    author_id = uuid4()
    client_message_id = uuid4()

    command = SendMessageCommand(
        server_id=server_id,
        channel_id=channel_id,
        author_id=author_id,
        client_message_id=client_message_id,
        content="Integration message test",
    )

    result = await service.persist_channel_message(command)

    try:
        assert result.sequence == 1
        assert result.content == "Integration message test"

        # Verify stream
        stream = await database.channel_streams.find_one({"_id": channel_id})
        assert stream is not None
        assert stream["last_sequence"] == 1
        assert stream["server_id"] == server_id

        # Verify message
        stored_message = await database.messages.find_one({"_id": result.id})
        assert stored_message is not None
        assert stored_message["sequence"] == 1
        assert stored_message["author_id"] == author_id

        # Verify outbox
        outbox = await database.message_outbox.find_one({"payload.message_id": result.id})
        assert outbox is not None
        assert outbox["status"] == "pending"
        assert outbox["payload"]["sequence"] == 1
    finally:
        await database.message_outbox.delete_many({"channel_id": channel_id})
        await database.messages.delete_many({"channel_id": channel_id})
        await database.channel_streams.delete_one({"_id": channel_id})


async def test_message_service_allocates_sequential_sequences(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    client, database = runtime_database
    service = MessageService(database=database, client=client)

    server_id = uuid4()
    channel_id = uuid4()
    author_id = uuid4()

    try:
        results = []
        for i in range(3):
            command = SendMessageCommand(
                server_id=server_id,
                channel_id=channel_id,
                author_id=author_id,
                client_message_id=uuid4(),
                content=f"Message sequence {i + 1}",
            )
            res = await service.persist_channel_message(command)
            results.append(res)

        assert [r.sequence for r in results] == [1, 2, 3]

        stream = await database.channel_streams.find_one({"_id": channel_id})
        assert stream is not None
        assert stream["last_sequence"] == 3
    finally:
        await database.message_outbox.delete_many({"channel_id": channel_id})
        await database.messages.delete_many({"channel_id": channel_id})
        await database.channel_streams.delete_one({"_id": channel_id})


async def test_message_service_duplicate_submission_is_idempotent(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    client, database = runtime_database
    service = MessageService(database=database, client=client)

    server_id = uuid4()
    channel_id = uuid4()
    author_id = uuid4()
    client_message_id = uuid4()

    command = SendMessageCommand(
        server_id=server_id,
        channel_id=channel_id,
        author_id=author_id,
        client_message_id=client_message_id,
        content="Idempotent test message",
    )

    try:
        first_result = await service.persist_channel_message(command)
        second_result = await service.persist_channel_message(command)

        # Both calls return the exact same message result
        assert first_result.id == second_result.id
        assert first_result.sequence == second_result.sequence == 1

        # Only one message was inserted in the database
        count = await database.messages.count_documents({"channel_id": channel_id})
        assert count == 1

        # Stream sequence did not advance
        stream = await database.channel_streams.find_one({"_id": channel_id})
        assert stream is not None
        assert stream["last_sequence"] == 1
    finally:
        await database.message_outbox.delete_many({"channel_id": channel_id})
        await database.messages.delete_many({"channel_id": channel_id})
        await database.channel_streams.delete_one({"_id": channel_id})


async def test_message_service_rejects_fenced_channel(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    client, database = runtime_database
    service = MessageService(database=database, client=client)

    fenced_stream = _stream_document()
    fenced_stream.update(deleted_at=_utc_now_millis(), deletion_event_id=uuid4())
    await database.channel_streams.insert_one(fenced_stream)

    command = SendMessageCommand(
        server_id=fenced_stream["server_id"],
        channel_id=fenced_stream["_id"],
        author_id=uuid4(),
        client_message_id=uuid4(),
        content="This should fail",
    )

    try:
        with pytest.raises(ChannelStreamFencedError, match="deleted or fenced"):
            await service.persist_channel_message(command)

        msg_count = await database.messages.count_documents({"channel_id": fenced_stream["_id"]})
        assert msg_count == 0
    finally:
        await database.channel_streams.delete_one({"_id": fenced_stream["_id"]})
