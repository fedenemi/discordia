"""Unit tests for MessageService transactional persistence logic."""

from datetime import UTC, datetime
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from bson.int64 import Int64
from pymongo.errors import DuplicateKeyError

from app.modules.messages import (
    ChannelHistoryResponse,
    ChannelStreamFencedError,
    MessageResult,
    MessageService,
    MessageValidationError,
    SendMessageCommand,
    SequenceAllocationError,
)
from app.modules.messages.schemas import EditMessageCommand, MessageMentionResult
from tests.mention_fixtures import recipient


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
    database.messages.find_one.return_value = None
    database.__getitem__.return_value = AsyncMock()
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
    database.messages.find_one.return_value = None
    database.__getitem__.return_value = AsyncMock()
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
    database.messages.find_one.return_value = None
    database.__getitem__.return_value = AsyncMock()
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
    database.messages.find_one.return_value = None
    database.__getitem__.return_value = AsyncMock()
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
    database.messages.find_one = AsyncMock(side_effect=[None, existing_doc])

    service = MessageService(database=database, client=client)

    result = await service.persist_channel_message(command)

    # Returned existing message without failing
    assert result.id == existing_doc["_id"]
    assert result.sequence == 5
    assert database.messages.find_one.await_count == 2
    database.messages.find_one.assert_awaited_with(
        {
            "author_id": command.author_id,
            "client_message_id": command.client_message_id,
        }
    )


@pytest.mark.asyncio
async def test_persist_retries_on_sequence_allocation_conflict() -> None:
    client, session = _mock_session_context()
    database = AsyncMock()
    database.messages.find_one.return_value = None
    database.__getitem__.return_value = AsyncMock()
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
    database.messages.find_one.return_value = None
    database.__getitem__.return_value = AsyncMock()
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
    database.messages.find_one.return_value = None
    database.__getitem__.return_value = AsyncMock()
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


def _mock_messages_find(database: MagicMock, docs: list[dict]) -> tuple[MagicMock, MagicMock]:
    cursor = MagicMock()
    cursor.sort.return_value = cursor
    cursor.limit.return_value = cursor
    cursor.to_list = AsyncMock(return_value=docs)
    collection = MagicMock()
    collection.find.return_value = cursor
    collection.with_options.return_value = collection
    database.messages = collection
    database.message_reactions.aggregate = AsyncMock(return_value=AsyncMock())
    return collection, cursor


def _mock_active_server(database: MagicMock) -> None:
    collection = MagicMock()
    collection.with_options.return_value = collection
    collection.find_one = AsyncMock(return_value=None)
    database.server_streams = collection


@pytest.mark.asyncio
async def test_get_channel_history_empty_channel() -> None:
    database = AsyncMock()
    database.messages.find_one.return_value = None
    database.__getitem__.return_value = AsyncMock()
    database.channel_streams.find_one = AsyncMock(return_value=None)
    _mock_messages_find(database, [])

    client, _ = _mock_session_context()
    service = MessageService(database=database, client=client)
    channel_id = uuid4()
    result = await service.get_channel_history(channel_id, limit=50)

    assert isinstance(result, ChannelHistoryResponse)
    assert result.items == []
    assert result.has_more is False
    assert result.next_cursor is None


@pytest.mark.asyncio
async def test_get_channel_history_fenced_channel_raises_error() -> None:
    database = AsyncMock()
    database.messages.find_one.return_value = None
    database.__getitem__.return_value = AsyncMock()
    channel_id = uuid4()
    database.channel_streams.find_one = AsyncMock(
        return_value={"_id": channel_id, "deleted_at": datetime.now(UTC)}
    )

    client, _ = _mock_session_context()
    service = MessageService(database=database, client=client)
    with pytest.raises(ChannelStreamFencedError, match="deleted"):
        await service.get_channel_history(channel_id)


@pytest.mark.asyncio
@pytest.mark.parametrize("invalid_limit", [0, -1, 101, 1000])
async def test_get_channel_history_invalid_limit(invalid_limit: int) -> None:
    service = MessageService(database=AsyncMock())
    with pytest.raises(MessageValidationError, match="limit must be between 1 and 100"):
        await service.get_channel_history(uuid4(), limit=invalid_limit)


@pytest.mark.asyncio
@pytest.mark.parametrize("invalid_before", [0, -1, -50])
async def test_get_channel_history_invalid_before(invalid_before: int) -> None:
    service = MessageService(database=AsyncMock())
    with pytest.raises(
        MessageValidationError, match="before cursor must be greater than or equal to 1"
    ):
        await service.get_channel_history(uuid4(), before=invalid_before)


@pytest.mark.asyncio
async def test_get_channel_history_chronological_ordering_and_has_more() -> None:
    database = AsyncMock()
    database.messages.find_one.return_value = None
    database.__getitem__.return_value = AsyncMock()
    channel_id = uuid4()
    server_id = uuid4()
    author_id = uuid4()
    database.channel_streams.find_one = AsyncMock(
        return_value={"_id": channel_id, "server_id": server_id, "deleted_at": None}
    )
    _mock_active_server(database)

    now = datetime.now(UTC)
    # Database returns 3 docs (limit 2 + 1) sorted descending: seq 10, seq 9, seq 8
    docs = [
        {
            "_id": uuid4(),
            "server_id": server_id,
            "channel_id": channel_id,
            "author_id": author_id,
            "client_message_id": uuid4(),
            "sequence": Int64(10),
            "content": "msg 10",
            "created_at": now,
        },
        {
            "_id": uuid4(),
            "server_id": server_id,
            "channel_id": channel_id,
            "author_id": author_id,
            "client_message_id": uuid4(),
            "sequence": Int64(9),
            "content": "msg 9",
            "created_at": now,
        },
        {
            "_id": uuid4(),
            "server_id": server_id,
            "channel_id": channel_id,
            "author_id": author_id,
            "client_message_id": uuid4(),
            "sequence": Int64(8),
            "content": "msg 8",
            "created_at": now,
        },
    ]
    _mock_messages_find(database, docs)

    client, _ = _mock_session_context()
    service = MessageService(database=database, client=client)
    result = await service.get_channel_history(channel_id, limit=2)

    # Output must be sliced to limit 2 and reversed into chronological order: seq 9, seq 10
    assert len(result.items) == 2
    assert result.items[0].sequence == 9
    assert result.items[1].sequence == 10
    assert result.has_more is True
    assert result.next_cursor == 9


@pytest.mark.asyncio
async def test_get_channel_history_with_before_filter() -> None:
    database = AsyncMock()
    database.messages.find_one.return_value = None
    database.__getitem__.return_value = AsyncMock()
    channel_id = uuid4()
    server_id = uuid4()
    author_id = uuid4()
    database.channel_streams.find_one = AsyncMock(
        return_value={"_id": channel_id, "server_id": server_id, "deleted_at": None}
    )
    _mock_active_server(database)

    now = datetime.now(UTC)
    # Only 2 docs returned when requesting limit 5 before sequence 9
    docs = [
        {
            "_id": uuid4(),
            "server_id": server_id,
            "channel_id": channel_id,
            "author_id": author_id,
            "client_message_id": uuid4(),
            "sequence": Int64(8),
            "content": "msg 8",
            "created_at": now,
        },
        {
            "_id": uuid4(),
            "server_id": server_id,
            "channel_id": channel_id,
            "author_id": author_id,
            "client_message_id": uuid4(),
            "sequence": Int64(7),
            "content": "msg 7",
            "created_at": now,
        },
    ]
    collection, _ = _mock_messages_find(database, docs)

    client, _ = _mock_session_context()
    service = MessageService(database=database, client=client)
    result = await service.get_channel_history(channel_id, before=9, limit=5)

    # Verify query filter included sequence < 9
    find_filter = collection.find.call_args[0][0]
    assert find_filter["channel_id"] == channel_id
    assert find_filter["sequence"] == {"$lt": Int64(9)}

    assert len(result.items) == 2
    assert result.items[0].sequence == 7
    assert result.items[1].sequence == 8
    assert result.has_more is False
    assert result.next_cursor is None


@pytest.mark.asyncio
async def test_get_channel_messages_after_success() -> None:
    database = AsyncMock()
    database.messages.find_one.return_value = None
    database.__getitem__.return_value = AsyncMock()
    channel_id = uuid4()
    server_id = uuid4()
    author_id = uuid4()
    database.channel_streams.find_one = AsyncMock(
        return_value={"_id": channel_id, "server_id": server_id, "deleted_at": None}
    )
    _mock_active_server(database)

    now = datetime.now(UTC)
    docs = [
        {
            "_id": uuid4(),
            "server_id": server_id,
            "channel_id": channel_id,
            "author_id": author_id,
            "client_message_id": uuid4(),
            "sequence": Int64(6),
            "content": "msg 6",
            "created_at": now,
        },
        {
            "_id": uuid4(),
            "server_id": server_id,
            "channel_id": channel_id,
            "author_id": author_id,
            "client_message_id": uuid4(),
            "sequence": Int64(7),
            "content": "msg 7",
            "created_at": now,
        },
    ]
    collection, cursor = _mock_messages_find(database, docs)

    service = MessageService(database=database)
    results = await service.get_channel_messages_after(
        channel_id,
        after=5,
        through=7,
        limit=50,
    )

    # Verify query filter included sequence > 5 and ascending sort
    find_filter = collection.find.call_args[0][0]
    assert find_filter["channel_id"] == channel_id
    assert find_filter["sequence"] == {"$gt": Int64(5), "$lte": Int64(7)}
    cursor.sort.assert_called_once_with("sequence", 1)
    cursor.limit.assert_called_once_with(50)

    assert len(results) == 2
    assert results[0].sequence == 6
    assert results[1].sequence == 7
    assert results[0].content == "msg 6"


@pytest.mark.asyncio
async def test_get_channel_messages_after_fenced_channel_raises_error() -> None:
    database = AsyncMock()
    database.messages.find_one.return_value = None
    database.__getitem__.return_value = AsyncMock()
    channel_id = uuid4()
    database.channel_streams.find_one = AsyncMock(
        return_value={"_id": channel_id, "deleted_at": datetime.now(UTC)}
    )

    service = MessageService(database=database)
    with pytest.raises(ChannelStreamFencedError, match="deleted or fenced"):
        await service.get_channel_messages_after(channel_id, after=1)


@pytest.mark.asyncio
@pytest.mark.parametrize("invalid_after", [0, -1, -10])
async def test_get_channel_messages_after_invalid_after(invalid_after: int) -> None:
    service = MessageService(database=AsyncMock())
    with pytest.raises(
        MessageValidationError, match="after cursor must be greater than or equal to 1"
    ):
        await service.get_channel_messages_after(uuid4(), after=invalid_after)


@pytest.mark.asyncio
@pytest.mark.parametrize("invalid_limit", [0, -1, 101, 200])
async def test_get_channel_messages_after_invalid_limit(invalid_limit: int) -> None:
    service = MessageService(database=AsyncMock())
    with pytest.raises(MessageValidationError, match="limit must be between 1 and 100"):
        await service.get_channel_messages_after(uuid4(), after=1, limit=invalid_limit)


@pytest.mark.asyncio
async def test_get_channel_messages_after_empty_stream() -> None:
    database = AsyncMock()
    database.messages.find_one.return_value = None
    database.__getitem__.return_value = AsyncMock()
    database.channel_streams.find_one = AsyncMock(return_value=None)
    _mock_messages_find(database, [])

    service = MessageService(database=database)
    results = await service.get_channel_messages_after(uuid4(), after=1)
    assert results == []


@pytest.mark.asyncio
async def test_persist_message_with_mentions_and_recipients_creates_both_outbox_events() -> None:
    client, session = _mock_session_context()
    database = AsyncMock()
    database.messages.find_one.return_value = None
    database.__getitem__.return_value = AsyncMock()
    database.channel_streams.find_one = AsyncMock(return_value=None)
    database.channel_streams.insert_one = AsyncMock()
    database.messages.insert_one = AsyncMock()
    database.message_outbox.insert_one = AsyncMock()

    service = MessageService(database=database, client=client)
    target_user_id = uuid4()
    recipient_id = uuid4()
    command = SendMessageCommand(
        server_id=uuid4(),
        channel_id=uuid4(),
        author_id=uuid4(),
        client_message_id=uuid4(),
        content=f"Hello <@{target_user_id}>",
        mentions=[MessageMentionResult(kind="user", target_id=target_user_id)],
        recipients=[recipient(recipient_id)],
    )

    result = await service.persist_channel_message(command)

    assert result.mentions == [MessageMentionResult(kind="user", target_id=target_user_id)]
    assert database.message_outbox.insert_one.await_count == 2
    calls = database.message_outbox.insert_one.call_args_list
    first_outbox = calls[0][0][0]
    second_outbox = calls[1][0][0]
    assert first_outbox["event_type"] == "communications.message_created.v1"
    assert second_outbox["event_type"] == "communications.message_mentions_created.v1"
    assert second_outbox["payload"]["recipients"] == [r.model_dump() for r in command.recipients]
    assert second_outbox["payload"]["sequence"] == "1"


@pytest.mark.asyncio
async def test_persist_message_with_mentions_empty_audience_creates_one_outbox() -> None:
    client, session = _mock_session_context()
    database = AsyncMock()
    database.messages.find_one.return_value = None
    database.__getitem__.return_value = AsyncMock()
    database.channel_streams.find_one = AsyncMock(return_value=None)
    database.channel_streams.insert_one = AsyncMock()
    database.messages.insert_one = AsyncMock()
    database.message_outbox.insert_one = AsyncMock()

    service = MessageService(database=database, client=client)
    command = SendMessageCommand(
        server_id=uuid4(),
        channel_id=uuid4(),
        author_id=uuid4(),
        client_message_id=uuid4(),
        content="Hello @everyone",
        mentions=[MessageMentionResult(kind="everyone", target_id=None)],
        recipients=[],
    )

    result = await service.persist_channel_message(command)

    assert result.mentions == [MessageMentionResult(kind="everyone", target_id=None)]
    database.message_outbox.insert_one.assert_awaited_once()
    outbox_arg = database.message_outbox.insert_one.call_args[0][0]
    assert outbox_arg["event_type"] == "communications.message_created.v1"


@pytest.mark.asyncio
async def test_persist_message_rolls_back_if_mentions_outbox_fails() -> None:
    client, session = _mock_session_context()
    database = AsyncMock()
    database.messages.find_one.return_value = None
    database.__getitem__.return_value = AsyncMock()
    database.channel_streams.find_one = AsyncMock(return_value=None)
    database.channel_streams.insert_one = AsyncMock()
    database.messages.insert_one = AsyncMock()
    # First outbox insert succeeds, second (mentions) fails
    database.message_outbox.insert_one = AsyncMock(
        side_effect=[None, RuntimeError("outbox insert failed")]
    )

    service = MessageService(database=database, client=client)
    target_user_id = uuid4()
    command = SendMessageCommand(
        server_id=uuid4(),
        channel_id=uuid4(),
        author_id=uuid4(),
        client_message_id=uuid4(),
        content=f"Hello <@{target_user_id}>",
        mentions=[MessageMentionResult(kind="user", target_id=target_user_id)],
        recipients=[recipient()],
    )

    with pytest.raises(RuntimeError, match="outbox insert failed"):
        await service.persist_channel_message(command)


@pytest.mark.asyncio
async def test_get_channel_history_legacy_messages_default_to_empty_mentions() -> None:
    database = AsyncMock()
    database.messages.find_one.return_value = None
    database.__getitem__.return_value = AsyncMock()
    channel_id = uuid4()
    database.channel_streams.find_one = AsyncMock(
        return_value={"_id": channel_id, "server_id": uuid4()}
    )
    legacy_doc = {
        "_id": uuid4(),
        "channel_id": channel_id,
        "server_id": uuid4(),
        "author_id": uuid4(),
        "client_message_id": uuid4(),
        "sequence": Int64(1),
        "content": "Legacy message without mentions field",
        "created_at": datetime.now(UTC),
        "revision": 0,
    }
    _mock_messages_find(database, [legacy_doc])
    _mock_active_server(database)

    client, _ = _mock_session_context()
    service = MessageService(database=database, client=client)
    result = await service.get_channel_history(channel_id, limit=50)

    assert len(result.items) == 1
    assert result.items[0].mentions == []


@pytest.mark.asyncio
async def test_get_channel_history_with_mentions() -> None:
    database = AsyncMock()
    database.messages.find_one.return_value = None
    database.__getitem__.return_value = AsyncMock()
    channel_id = uuid4()
    database.channel_streams.find_one = AsyncMock(
        return_value={"_id": channel_id, "server_id": uuid4()}
    )
    target_id = uuid4()
    doc_with_mentions = {
        "_id": uuid4(),
        "channel_id": channel_id,
        "server_id": uuid4(),
        "author_id": uuid4(),
        "client_message_id": uuid4(),
        "sequence": Int64(2),
        "content": f"Message with <@{target_id}> and @everyone",
        "created_at": datetime.now(UTC),
        "revision": 0,
        "mentions": [
            {"kind": "user", "target_id": target_id},
            {"kind": "everyone", "target_id": None},
        ],
    }
    _mock_messages_find(database, [doc_with_mentions])
    _mock_active_server(database)

    client, _ = _mock_session_context()
    service = MessageService(database=database, client=client)
    result = await service.get_channel_history(channel_id, limit=50)

    assert len(result.items) == 1
    assert result.items[0].mentions == [
        MessageMentionResult(kind="user", target_id=target_id),
        MessageMentionResult(kind="everyone", target_id=None),
    ]


@pytest.mark.asyncio
async def test_edit_message_without_prior_revision_succeeds() -> None:
    client, session = _mock_session_context()
    database = AsyncMock()
    database.messages.find_one.return_value = None
    database.__getitem__.return_value = AsyncMock()

    server_id = uuid4()
    channel_id = uuid4()
    message_id = uuid4()
    author_id = uuid4()

    stream_doc = {
        "_id": channel_id,
        "server_id": server_id,
        "last_message_at": None,
        "deleted_at": None,
    }
    database.channel_streams.find_one = AsyncMock(return_value=stream_doc)
    guard_result = MagicMock(modified_count=1)
    database.channel_streams.update_one = AsyncMock(return_value=guard_result)

    server_stream_doc = {
        "_id": server_id,
        "last_activity_at": datetime.now(UTC),
        "deleted_at": None,
    }
    database.server_streams.find_one_and_update = AsyncMock(return_value=server_stream_doc)
    database.server_member_activity.update_one = AsyncMock()

    # Document prior to revision 0 schema: no revision field, no mentions field
    historical_doc = {
        "_id": message_id,
        "channel_id": channel_id,
        "server_id": server_id,
        "author_id": author_id,
        "client_message_id": uuid4(),
        "sequence": Int64(1),
        "content": "Original historical message",
        "created_at": datetime.now(UTC),
        "deleted_at": None,
    }
    database.messages.find_one = AsyncMock(return_value=historical_doc)

    updated_doc = {
        **historical_doc,
        "content": "Updated content",
        "revision": 1,
        "edited_at": datetime.now(UTC),
        "mentions": [],
    }
    database.messages.find_one_and_update = AsyncMock(return_value=updated_doc)

    service = MessageService(database=database, client=client)
    command = EditMessageCommand(
        channel_id=channel_id,
        message_id=message_id,
        author_id=author_id,
        content="Updated content",
    )

    result = await service.edit_message(command)

    assert result.id == message_id
    assert result.content == "Updated content"
    assert result.revision == 1
    assert result.mentions == []

    # Verify that find_one_and_update did NOT filter by revision
    update_filter = database.messages.find_one_and_update.call_args[0][0]
    assert "revision" not in update_filter
    assert update_filter["_id"] == message_id
    assert update_filter["channel_id"] == channel_id
    assert update_filter["author_id"] == author_id
