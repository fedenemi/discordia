"""Live MongoDB checks for redaction, recovery, and the channel-deletion race."""

import asyncio
import os
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from pymongo.asynchronous.database import AsyncDatabase

from app.modules.messages.exceptions import ChannelStreamFencedError
from app.modules.messages.repository import MessageRepository
from app.modules.messages.schemas import DeleteMessageCommand, SendMessageCommand
from app.modules.messages.service import MessageService

pytest_plugins = ["tests.integration.test_mongodb"]

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        os.getenv("RUN_MONGODB_INTEGRATION_TESTS") != "1",
        reason="set RUN_MONGODB_INTEGRATION_TESTS=1 to use the isolated test database",
    ),
]


def _verifier() -> SimpleNamespace:
    return SimpleNamespace(
        can_view_channel=AsyncMock(return_value=True),
        can_manage_messages=AsyncMock(return_value=False),
    )


async def _send(service: MessageService, server_id, channel_id, author_id, content: str):
    return await service.persist_channel_message(
        SendMessageCommand(
            server_id=server_id,
            channel_id=channel_id,
            author_id=author_id,
            client_message_id=uuid4(),
            content=content,
        )
    )


async def _clean(database: AsyncDatabase[dict[str, Any]], channel_id) -> None:
    await database.message_outbox.delete_many({"channel_id": channel_id})
    await database.messages.delete_many({"channel_id": channel_id})
    await database.channel_streams.delete_one({"_id": channel_id})


async def test_delete_is_idempotent_and_history_never_returns_text(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    client, database = runtime_database
    service = MessageService(database=database, client=client)
    server_id, channel_id, author_id = (uuid4() for _ in range(3))
    try:
        anchor = await _send(service, server_id, channel_id, author_id, "Earlier")
        target = await _send(service, server_id, channel_id, author_id, "Remove this")
        later = await _send(service, server_id, channel_id, author_id, "Later")
        stored_before = await database.messages.find_one({"_id": target.id})
        stream_before = await database.channel_streams.find_one({"_id": channel_id})
        command = DeleteMessageCommand(
            channel_id=channel_id, message_id=target.id, requester_id=author_id
        )

        first = await service.delete_message(command, _verifier())
        second = await service.delete_message(command, _verifier())

        assert first == second
        assert first.content is None and first.deleted_at is not None
        assert first.revision == 1 and first.sequence == target.sequence
        assert (first.id, first.author_id, first.created_at) == (
            target.id,
            target.author_id,
            stored_before["created_at"],
        )
        history = await service.get_channel_history(channel_id)
        assert [message.id for message in history.items] == [anchor.id, later.id]
        replay = await service.get_channel_messages_after(channel_id, after=anchor.sequence)
        assert [message.id for message in replay] == [target.id, later.id]
        assert replay[0].content is None
        stream_after = await database.channel_streams.find_one({"_id": channel_id})
        assert stream_after["last_sequence"] == stream_before["last_sequence"]
        assert stream_after["last_message_at"] == stream_before["last_message_at"]
        assert await database.message_outbox.count_documents({"channel_id": channel_id}) == 3
    finally:
        await _clean(database, channel_id)


async def test_delete_stream_write_serializes_with_channel_fence(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    client, database = runtime_database
    server_id, channel_id, author_id = (uuid4() for _ in range(3))
    initial = MessageService(database=database, client=client)
    guard_written = asyncio.Event()
    release_delete = asyncio.Event()

    class PausedRepository(MessageRepository):
        async def _advance_mutation_stream_guard(self, session, guarded_channel_id):
            result = await super()._advance_mutation_stream_guard(session, guarded_channel_id)
            guard_written.set()
            await release_delete.wait()
            return result

    try:
        target = await _send(initial, server_id, channel_id, author_id, "Race target")
        command = DeleteMessageCommand(
            channel_id=channel_id, message_id=target.id, requester_id=author_id
        )
        service = MessageService(repository=PausedRepository(database, client))
        delete_task = asyncio.create_task(service.delete_message(command, _verifier()))
        await asyncio.wait_for(guard_written.wait(), timeout=5)
        fence_task = asyncio.create_task(
            MessageRepository(database, client).fence_channel_stream(channel_id, server_id, uuid4())
        )
        await asyncio.sleep(0.1)
        assert not fence_task.done(), "The fence overtook an uncommitted delete guard"
        release_delete.set()
        deleted, fenced = await asyncio.wait_for(
            asyncio.gather(delete_task, fence_task), timeout=10
        )
        assert deleted.content is None and deleted.revision == 1
        assert fenced["deleted_at"] is not None
        with pytest.raises(ChannelStreamFencedError):
            await initial.delete_message(command, _verifier())
    finally:
        release_delete.set()
        await _clean(database, channel_id)
