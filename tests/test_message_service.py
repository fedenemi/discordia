"""Unit tests for MessageService transactional persistence logic."""

from datetime import UTC, datetime
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from bson.int64 import Int64
from pymongo.errors import DuplicateKeyError

from app.modules.messages import (
    ChannelStreamFencedError,
    MessageResult,
    MessageService,
    SendMessageCommand,
    SequenceAllocationError,
)


def _sample_command() -> SendMessageCommand:
    return SendMessageCommand(
        server_id=uuid4(),
        channel_id=uuid4(),
        author_id=uuid4(),
        client_message_id=uuid4(),
        content="Hello world!",
    )


def _mock_session_context():
    """Return a mock async context manager for client session and transaction."""
    session = AsyncMock()
    start_tx_cm = AsyncMock()
    start_tx_cm.__aenter__.return_value = session
    start_tx_cm.__aexit__.return_value = None

    session_cm = AsyncMock()
    session.start_transaction = AsyncMock(return_value=start_tx_cm)
    session_cm.__aenter__.return_value = session
    session_cm.__aexit__.return_value = None

    client = MagicMock()
    client.start_session.return_value = session_cm
    return client, session


@pytest.mark.asyncio
async def test_persist_creates_new_stream_when_none_exists() -> None:
    client, session = _mock_session_context()
    database = AsyncMock()
    database.channel_streams.find_one = AsyncMock(return_value=None)
    database.channel_streams.insert_one = AsyncMock()
    database.messages.insert_one = AsyncMock()
    database.message_outbox.insert_one = AsyncMock()

    service = MessageService(database=database, client=client)
    command = _sample_command()

    result = await service.persist_channel_message(command)

    assert isinstance(result, MessageResult)
    assert result.channel_id == command.channel_id
    assert result.author_id == command.author_id
    assert result.content == command.content
    assert result.sequence == 1

    # Verify channel_stream was inserted with initial sequence 1
    database.channel_streams.insert_one.assert_awaited_once()
    stream_arg = database.channel_streams.insert_one.call_args[0][0]
    assert stream_arg["_id"] == command.channel_id
    assert stream_arg["last_sequence"] == Int64(1)

    # Verify message document was inserted with sequence 1
    database.messages.insert_one.assert_awaited_once()
    msg_arg = database.messages.insert_one.call_args[0][0]
    assert msg_arg["sequence"] == Int64(1)
    assert msg_arg["content"] == "Hello world!"

    # Verify outbox event was created with matching sequence
    database.message_outbox.insert_one.assert_awaited_once()
    outbox_arg = database.message_outbox.insert_one.call_args[0][0]
    assert outbox_arg["status"] == "pending"
    assert outbox_arg["event_type"] == "communications.message_created.v1"
    assert outbox_arg["payload"]["sequence"] == Int64(1)


@pytest.mark.asyncio
async def test_persist_increments_existing_stream_sequence() -> None:
    client, session = _mock_session_context()
    database = AsyncMock()
    command = _sample_command()
    existing_stream = {
        "_id": command.channel_id,
        "server_id": command.server_id,
        "last_sequence": Int64(42),
        "deleted_at": None,
    }
    database.channel_streams.find_one = AsyncMock(return_value=existing_stream)
    update_result = MagicMock(modified_count=1)
    database.channel_streams.update_one = AsyncMock(return_value=update_result)
    database.messages.insert_one = AsyncMock()
    database.message_outbox.insert_one = AsyncMock()

    service = MessageService(database=database, client=client)

    result = await service.persist_channel_message(command)

    assert result.sequence == 43

    # Verify channel_stream update was called with sequence 43
    database.channel_streams.update_one.assert_awaited_once()
    update_filter = database.channel_streams.update_one.call_args[0][0]
    update_set = database.channel_streams.update_one.call_args[0][1]["$set"]
    assert update_filter["last_sequence"] == Int64(42)
    assert update_set["last_sequence"] == Int64(43)


@pytest.mark.asyncio
async def test_persist_rejects_fenced_or_deleted_channel() -> None:
    client, session = _mock_session_context()
    database = AsyncMock()
    deleted_stream = {
        "_id": uuid4(),
        "server_id": uuid4(),
        "last_sequence": Int64(10),
        "deleted_at": datetime.now(UTC),
    }
    database.channel_streams.find_one = AsyncMock(return_value=deleted_stream)

    service = MessageService(database=database, client=client)
    command = _sample_command()

    with pytest.raises(ChannelStreamFencedError, match="deleted or fenced"):
        await service.persist_channel_message(command)

    database.messages.insert_one.assert_not_awaited()
    database.message_outbox.insert_one.assert_not_awaited()


@pytest.mark.asyncio
async def test_persist_handles_duplicate_key_error_idempotently() -> None:
    client, session = _mock_session_context()
    database = AsyncMock()
    # Trigger DuplicateKeyError on message insert
    database.channel_streams.find_one = AsyncMock(return_value=None)
    database.channel_streams.insert_one = AsyncMock()
    database.messages.insert_one = AsyncMock(
        side_effect=DuplicateKeyError("E11000 duplicate key error")
    )

    command = _sample_command()
    existing_doc = {
        "_id": uuid4(),
        "server_id": command.server_id,
        "channel_id": command.channel_id,
        "author_id": command.author_id,
        "client_message_id": command.client_message_id,
        "sequence": Int64(5),
        "content": command.content,
        "created_at": datetime(2026, 9, 9, 12, 0, tzinfo=UTC),
    }
    database.messages.find_one = AsyncMock(return_value=existing_doc)

    service = MessageService(database=database, client=client)

    result = await service.persist_channel_message(command)

    # Returned existing message without failing
    assert result.id == existing_doc["_id"]
    assert result.sequence == 5
    database.messages.find_one.assert_awaited_once_with(
        {
            "author_id": command.author_id,
            "client_message_id": command.client_message_id,
        }
    )


@pytest.mark.asyncio
async def test_persist_retries_on_sequence_allocation_conflict() -> None:
    client, session = _mock_session_context()
    database = AsyncMock()
    command = _sample_command()
    stream_first = {
        "_id": command.channel_id,
        "server_id": command.server_id,
        "last_sequence": Int64(10),
        "deleted_at": None,
    }
    stream_second = {
        "_id": command.channel_id,
        "server_id": command.server_id,
        "last_sequence": Int64(11),
        "deleted_at": None,
    }

    # First attempt conflicts (modified_count=0), second succeeds (modified_count=1)
    database.channel_streams.find_one = AsyncMock(side_effect=[stream_first, stream_second])
    database.channel_streams.update_one = AsyncMock(
        side_effect=[MagicMock(modified_count=0), MagicMock(modified_count=1)]
    )
    database.messages.insert_one = AsyncMock()
    database.message_outbox.insert_one = AsyncMock()

    service = MessageService(database=database, client=client)

    result = await service.persist_channel_message(command)

    assert result.sequence == 12
    assert database.channel_streams.update_one.await_count == 2


@pytest.mark.asyncio
async def test_persist_raises_when_retries_exhausted() -> None:
    client, session = _mock_session_context()
    database = AsyncMock()
    command = _sample_command()
    stream = {
        "_id": command.channel_id,
        "server_id": command.server_id,
        "last_sequence": Int64(1),
        "deleted_at": None,
    }
    database.channel_streams.find_one = AsyncMock(return_value=stream)
    # Always conflict
    database.channel_streams.update_one = AsyncMock(return_value=MagicMock(modified_count=0))

    service = MessageService(database=database, client=client)

    with pytest.raises(SequenceAllocationError, match="Failed to allocate sequence"):
        await service.persist_channel_message(command)


@pytest.mark.asyncio
async def test_persist_retries_on_concurrent_stream_bootstrap_duplicate_key_error() -> None:
    client, session = _mock_session_context()
    database = AsyncMock()
    command = _sample_command()

    # Attempt 1: stream is None, but insert_one collides with DuplicateKeyError
    # (another concurrent request won the race to bootstrap the stream).
    # Attempt 2: stream is found with last_sequence 1, and update_one succeeds
    existing_stream = {
        "_id": command.channel_id,
        "server_id": command.server_id,
        "last_sequence": Int64(1),
        "deleted_at": None,
    }
    database.channel_streams.find_one = AsyncMock(side_effect=[None, existing_stream])
    database.channel_streams.insert_one = AsyncMock(
        side_effect=DuplicateKeyError("E11000 duplicate key error on channel_streams._id")
    )
    database.channel_streams.update_one = AsyncMock(return_value=MagicMock(modified_count=1))
    database.messages.insert_one = AsyncMock()
    database.message_outbox.insert_one = AsyncMock()

    service = MessageService(database=database, client=client)

    result = await service.persist_channel_message(command)

    assert result.sequence == 2
    assert database.channel_streams.find_one.await_count == 2
    assert database.channel_streams.insert_one.await_count == 1
    assert database.channel_streams.update_one.await_count == 1
