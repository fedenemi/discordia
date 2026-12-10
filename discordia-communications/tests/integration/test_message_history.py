"""Integration tests for channel history pagination against an isolated MongoDB replica set."""

import os
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

import pytest
from bson.int64 import Int64
from pymongo.asynchronous.database import AsyncDatabase

from app.modules.messages import (
    ChannelHistoryResponse,
    ChannelStreamFencedError,
    MessageService,
    SendMessageCommand,
)

pytest_plugins = ["tests.integration.test_mongodb"]

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        os.getenv("RUN_MONGODB_INTEGRATION_TESTS") != "1",
        reason="set RUN_MONGODB_INTEGRATION_TESTS=1 to use the isolated test database",
    ),
]


async def test_message_history_pagination_and_ordering(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    client, database = runtime_database
    service = MessageService(database=database, client=client)

    server_id = uuid4()
    channel_id = uuid4()
    author_id = uuid4()
    total_messages = 120

    try:
        # Seed 120 messages through the service
        for i in range(1, total_messages + 1):
            command = SendMessageCommand(
                server_id=server_id,
                channel_id=channel_id,
                author_id=author_id,
                client_message_id=uuid4(),
                content=f"Message {i:03d}",
            )
            result = await service.persist_channel_message(command)
            assert result.sequence == i

        # Page 1: latest 50 messages (sequences 71 to 120)
        page1: ChannelHistoryResponse = await service.get_channel_history(channel_id, limit=50)
        assert len(page1.items) == 50
        assert page1.has_more is True
        assert page1.next_cursor == 71
        assert [m.sequence for m in page1.items] == list(range(71, 121))
        assert page1.items[0].content == "Message 071"
        assert page1.items[-1].content == "Message 120"

        # Page 2: older 50 messages before sequence 71 (sequences 21 to 70)
        page2: ChannelHistoryResponse = await service.get_channel_history(
            channel_id, before=page1.next_cursor, limit=50
        )
        assert len(page2.items) == 50
        assert page2.has_more is True
        assert page2.next_cursor == 21
        assert [m.sequence for m in page2.items] == list(range(21, 71))

        # Page 3: remaining older messages before sequence 21 (sequences 1 to 20)
        page3: ChannelHistoryResponse = await service.get_channel_history(
            channel_id, before=page2.next_cursor, limit=50
        )
        assert len(page3.items) == 20
        assert page3.has_more is False
        assert page3.next_cursor is None
        assert [m.sequence for m in page3.items] == list(range(1, 21))

        # Reconstructed full history from pages
        all_reconstructed = page3.items + page2.items + page1.items
        assert [m.sequence for m in all_reconstructed] == list(range(1, 121))

    finally:
        await database.message_outbox.delete_many({"channel_id": channel_id})
        await database.messages.delete_many({"channel_id": channel_id})
        await database.channel_streams.delete_one({"_id": channel_id})


async def test_history_reads_edited_state_and_deleted_tombstone_in_order(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    client, database = runtime_database
    service = MessageService(database=database, client=client)
    server_id = uuid4()
    channel_id = uuid4()
    author_id = uuid4()
    changed_at = datetime.now(UTC)

    try:
        created = []
        for number in range(1, 4):
            created.append(
                await service.persist_channel_message(
                    SendMessageCommand(
                        server_id=server_id,
                        channel_id=channel_id,
                        author_id=author_id,
                        client_message_id=uuid4(),
                        content=f"Message {number}",
                    )
                )
            )

        await database.messages.update_one(
            {"_id": created[1].id},
            {"$set": {"content": "Corrected", "edited_at": changed_at, "revision": 1}},
        )
        await database.messages.update_one(
            {"_id": created[2].id},
            {"$set": {"content": None, "deleted_at": changed_at, "revision": 1}},
        )

        page = await service.get_channel_history(channel_id)
        recovery = await service.get_channel_messages_after(channel_id, after=1)
        assert [message.id for message in page.items] == [item.id for item in created[:2]]
        assert [message.sequence for message in page.items] == [1, 2]
        assert page.items[1].content == "Corrected"
        assert page.items[1].edited_at is not None
        assert page.items[1].revision == 1
        assert [message.sequence for message in recovery] == [2, 3]
        assert recovery[1].content is None
        assert recovery[1].deleted_at is not None
    finally:
        await database.message_outbox.delete_many({"channel_id": channel_id})
        await database.messages.delete_many({"channel_id": channel_id})
        await database.channel_streams.delete_one({"_id": channel_id})


async def test_message_history_fenced_channel_raises_error(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    client, database = runtime_database
    service = MessageService(database=database, client=client)

    server_id = uuid4()
    channel_id = uuid4()
    now = datetime.now(UTC)

    # Insert a fenced stream
    fenced_stream = {
        "_id": channel_id,
        "server_id": server_id,
        "last_sequence": Int64(10),
        "last_message_at": now,
        "created_at": now,
        "deleted_at": now,
        "deletion_event_id": uuid4(),
        "history_purged_at": None,
        "purge_event_id": None,
    }
    await database.channel_streams.insert_one(fenced_stream)

    try:
        with pytest.raises(ChannelStreamFencedError, match="deleted or fenced"):
            await service.get_channel_history(channel_id)
    finally:
        await database.channel_streams.delete_one({"_id": channel_id})


async def test_message_recovery_after_sequence(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    client, database = runtime_database
    service = MessageService(database=database, client=client)

    server_id = uuid4()
    channel_id = uuid4()
    author_id = uuid4()

    try:
        for i in range(1, 6):
            command = SendMessageCommand(
                server_id=server_id,
                channel_id=channel_id,
                author_id=author_id,
                client_message_id=uuid4(),
                content=f"Message {i}",
            )
            await service.persist_channel_message(command)

        # Recover messages strictly after sequence 2
        missed = await service.get_channel_messages_after(channel_id, after=2)
        assert len(missed) == 3
        assert [m.sequence for m in missed] == [3, 4, 5]
        assert [m.content for m in missed] == ["Message 3", "Message 4", "Message 5"]
    finally:
        await database.message_outbox.delete_many({"channel_id": channel_id})
        await database.messages.delete_many({"channel_id": channel_id})
        await database.channel_streams.delete_one({"_id": channel_id})
