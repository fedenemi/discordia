"""Integration tests for MessageService against an isolated MongoDB replica set."""

import os
from asyncio import Event, create_task, gather, shield, wait_for
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

import pytest
from pymongo.asynchronous.database import AsyncDatabase

from app.modules.messages import (
    ChannelStreamFencedError,
    MessageService,
    SendMessageCommand,
)
from app.modules.messages.exceptions import MessageNotFoundError
from app.modules.messages.repository import MessageRepository
from app.modules.messages.schemas import EditMessageCommand
from tests.integration.test_mongodb import _stream_document, _utc_now_millis

pytest_plugins = ["tests.integration.test_mongodb"]

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        os.getenv("RUN_MONGODB_INTEGRATION_TESTS") != "1",
        reason="set RUN_MONGODB_INTEGRATION_TESTS=1 to use the isolated test database",
    ),
]


async def test_edit_message_updates_history_without_moving_its_creation_position(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    client, database = runtime_database
    service = MessageService(database=database, client=client)
    server_id, channel_id, author_id = uuid4(), uuid4(), uuid4()
    created = await service.persist_channel_message(
        SendMessageCommand(
            server_id=server_id,
            channel_id=channel_id,
            author_id=author_id,
            client_message_id=uuid4(),
            content="Original",
        )
    )
    await database.messages.update_one({"_id": created.id}, {"$unset": {"revision": ""}})
    newer = await service.persist_channel_message(
        SendMessageCommand(
            server_id=server_id,
            channel_id=channel_id,
            author_id=author_id,
            client_message_id=uuid4(),
            content="Later message",
        )
    )
    stream_before_edit = await database.channel_streams.find_one({"_id": channel_id})
    command = EditMessageCommand(
        channel_id=channel_id,
        message_id=created.id,
        author_id=author_id,
        content="Corrected once",
    )
    try:
        first = await service.edit_message(command)
        second = await service.edit_message(command.model_copy(update={"content": "Final text"}))
        stored = await database.messages.find_one({"_id": created.id})
        stream_after_edit = await database.channel_streams.find_one({"_id": channel_id})
        history = await service.get_channel_history(channel_id)
        replay = await service.get_channel_messages_after(channel_id, after=newer.sequence)

        assert [first.revision, second.revision] == [1, 2]
        assert isinstance(first.edited_at, datetime) and first.edited_at.tzinfo is not None
        assert second.content == stored["content"] == history.items[0].content == "Final text"
        assert replay == []  # An older edit is reconciled from current history, not the cursor.
        assert second.edited_at == stored["edited_at"]
        assert second.deleted_at is None
        assert (second.id, second.author_id, second.client_message_id) == (
            created.id,
            created.author_id,
            created.client_message_id,
        )
        assert (second.sequence, second.created_at) == (created.sequence, stored["created_at"])
        assert stream_after_edit["last_sequence"] == stream_before_edit["last_sequence"]
        assert stream_after_edit["last_message_at"] == stream_before_edit["last_message_at"]
        assert await database.message_outbox.count_documents({"channel_id": channel_id}) == 2
    finally:
        await database.message_outbox.delete_many({"channel_id": channel_id})
        await database.messages.delete_many({"channel_id": channel_id})
        await database.channel_streams.delete_one({"_id": channel_id})


async def test_edit_message_requires_author_active_row_and_unfenced_channel(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    client, database = runtime_database
    service = MessageService(database=database, client=client)
    server_id, channel_id, author_id = uuid4(), uuid4(), uuid4()
    created = await service.persist_channel_message(
        SendMessageCommand(
            server_id=server_id,
            channel_id=channel_id,
            author_id=author_id,
            client_message_id=uuid4(),
            content="Protected text",
        )
    )
    command = EditMessageCommand(
        channel_id=channel_id,
        message_id=created.id,
        author_id=author_id,
        content="Attempted edit",
    )
    stream_before_denied_edits = await database.channel_streams.find_one({"_id": channel_id})
    try:
        for denied in (
            command.model_copy(update={"author_id": uuid4()}),
            command.model_copy(update={"message_id": uuid4()}),
        ):
            with pytest.raises(MessageNotFoundError):
                await service.edit_message(denied)
        with pytest.raises(ChannelStreamFencedError):
            await service.edit_message(command.model_copy(update={"channel_id": uuid4()}))
        stream_after_denied_edits = await database.channel_streams.find_one({"_id": channel_id})
        assert stream_after_denied_edits == stream_before_denied_edits

        await database.messages.update_one(
            {"_id": created.id},
            {"$set": {"content": None, "deleted_at": datetime.now(UTC), "revision": 1}},
        )
        with pytest.raises(MessageNotFoundError):
            await service.edit_message(command)
        await database.messages.update_one(
            {"_id": created.id},
            {"$set": {"content": "Protected text", "deleted_at": None, "revision": 0}},
        )
        await MessageRepository(database, client).fence_channel_stream(
            channel_id, server_id, uuid4()
        )
        with pytest.raises(ChannelStreamFencedError):
            await service.edit_message(command)
        stored = await database.messages.find_one({"_id": created.id})
        assert stored["content"] == "Protected text"
        assert stored["revision"] == 0
    finally:
        await database.message_outbox.delete_many({"channel_id": channel_id})
        await database.messages.delete_many({"channel_id": channel_id})
        await database.channel_streams.delete_one({"_id": channel_id})


async def test_concurrent_edits_commit_distinct_revisions(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    client, database = runtime_database
    service = MessageService(database=database, client=client)
    server_id, channel_id, author_id = uuid4(), uuid4(), uuid4()
    created = await service.persist_channel_message(
        SendMessageCommand(
            server_id=server_id,
            channel_id=channel_id,
            author_id=author_id,
            client_message_id=uuid4(),
            content="Original",
        )
    )
    command = EditMessageCommand(
        channel_id=channel_id,
        message_id=created.id,
        author_id=author_id,
        content="From first tab",
    )
    try:
        results = await gather(
            service.edit_message(command),
            service.edit_message(command.model_copy(update={"content": "From second tab"})),
        )
        stored = await database.messages.find_one({"_id": created.id})
        assert sorted(result.revision for result in results) == [1, 2]
        revisions = {result.revision: result for result in results}
        assert revisions[2].edited_at >= revisions[1].edited_at
        assert stored["revision"] == 2
        assert stored["content"] == next(
            result.content for result in results if result.revision == 2
        )
        assert stored["sequence"] == created.sequence
    finally:
        await database.message_outbox.delete_many({"channel_id": channel_id})
        await database.messages.delete_many({"channel_id": channel_id})
        await database.channel_streams.delete_one({"_id": channel_id})


async def test_edit_rejects_fence_committed_after_stream_read(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    """Force the old read/write gap and prove a later fence wins the transaction."""
    client, database = runtime_database
    repository = MessageRepository(database, client)
    service = MessageService(repository=repository)
    server_id, channel_id, author_id = uuid4(), uuid4(), uuid4()
    created = await service.persist_channel_message(
        SendMessageCommand(
            server_id=server_id,
            channel_id=channel_id,
            author_id=author_id,
            client_message_id=uuid4(),
            content="Original",
        )
    )
    read_done, resume_edit = Event(), Event()

    class PausedStreams:
        def __init__(self) -> None:
            self._collection = database.channel_streams
            self._paused = False

        async def find_one(self, *args: Any, **kwargs: Any) -> Any:
            result = await self._collection.find_one(*args, **kwargs)
            if kwargs.get("session") is not None and not self._paused:
                self._paused = True
                read_done.set()
                await resume_edit.wait()
            return result

        def __getattr__(self, name: str) -> Any:
            return getattr(self._collection, name)

    class PausedDatabase:
        channel_streams = PausedStreams()
        messages = database.messages

    paused_repository = MessageRepository(PausedDatabase(), client)
    edit_task = create_task(
        paused_repository.edit_message(
            EditMessageCommand(
                channel_id=channel_id,
                message_id=created.id,
                author_id=author_id,
                content="Must not commit",
            )
        )
    )
    try:
        await wait_for(read_done.wait(), timeout=5)
        await repository.fence_channel_stream(channel_id, server_id, uuid4())
        resume_edit.set()
        with pytest.raises(ChannelStreamFencedError):
            await wait_for(edit_task, timeout=5)
        stored = await database.messages.find_one({"_id": created.id})
        assert stored["content"] == "Original"
        assert stored["revision"] == 0
    finally:
        resume_edit.set()
        if not edit_task.done():
            edit_task.cancel()
            await gather(edit_task, return_exceptions=True)
        await database.message_outbox.delete_many({"channel_id": channel_id})
        await database.messages.delete_many({"channel_id": channel_id})
        await database.channel_streams.delete_one({"_id": channel_id})


async def test_restored_edit_guard_holds_fence_until_commit(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    """Restoring the timestamp must not release the stream write conflict."""
    client, database = runtime_database
    service = MessageService(database=database, client=client)
    server_id, channel_id, author_id = uuid4(), uuid4(), uuid4()
    await service.persist_channel_message(
        SendMessageCommand(
            server_id=server_id,
            channel_id=channel_id,
            author_id=author_id,
            client_message_id=uuid4(),
            content="Original",
        )
    )
    fence_attempted = Event()

    class ObservedStreams:
        async def find_one_and_update(self, *args: Any, **kwargs: Any) -> Any:
            fence_attempted.set()
            return await database.channel_streams.find_one_and_update(*args, **kwargs)

        def __getattr__(self, name: str) -> Any:
            return getattr(database.channel_streams, name)

    class ObservedDatabase:
        channel_streams = ObservedStreams()

        def __getattr__(self, name: str) -> Any:
            return getattr(database, name)

    fence_repository = MessageRepository(ObservedDatabase(), client)
    fence_task = None
    try:
        async with client.start_session() as session, await session.start_transaction():
            from app.modules.messages.stream_guard import guard_channel_stream

            original, _ = await guard_channel_stream(database, session, channel_id)
            await database.channel_streams.update_one(
                {"_id": channel_id},
                {"$set": {"last_message_at": original}},
                session=session,
            )
            fence_task = create_task(
                fence_repository.fence_channel_stream(channel_id, server_id, uuid4())
            )
            await wait_for(fence_attempted.wait(), timeout=5)
            with pytest.raises(TimeoutError):
                await wait_for(shield(fence_task), timeout=0.1)

        fenced = await wait_for(fence_task, timeout=5)
        stored = await database.channel_streams.find_one({"_id": channel_id})
        assert fenced["deleted_at"] is not None
        assert stored["last_message_at"] == original
    finally:
        if fence_task is not None and not fence_task.done():
            fence_task.cancel()
            await gather(fence_task, return_exceptions=True)
        await database.message_outbox.delete_many({"channel_id": channel_id})
        await database.messages.delete_many({"channel_id": channel_id})
        await database.channel_streams.delete_one({"_id": channel_id})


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
