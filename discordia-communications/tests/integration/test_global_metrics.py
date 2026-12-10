"""Verify durable global send accounting with actual replica-set transactions."""

import asyncio
import os
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from pymongo.asynchronous.collection import AsyncCollection

from app.core.metrics import MetricPeriod
from app.db.migrations.runner import run_migrations
from app.modules.messages.deletion import ChannelDeletionHandler, ServerDeletionHandler
from app.modules.messages.metrics import DAYS_COLLECTION, STATE_COLLECTION, MessageMetricRepository
from app.modules.messages.repository import MessageRepository
from app.modules.messages.schemas import (
    ChannelDeletedEventEnvelope,
    ChannelDeletedNotificationPayload,
    DeleteMessageCommand,
    EditMessageCommand,
    SendMessageCommand,
)
from tests.integration.test_server_deletion_integration import _cleanup_server, _deletion_event

pytest_plugins = ["tests.integration.test_mongodb"]
pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        os.getenv("RUN_MONGODB_INTEGRATION_TESTS") != "1",
        reason="requires isolated MongoDB replica set",
    ),
]


def command(server=None, channel=None):
    return SendMessageCommand(
        server_id=server or uuid4(),
        channel_id=channel or uuid4(),
        author_id=uuid4(),
        client_message_id=uuid4(),
        content="Metrics test message",
    )


def today_period():
    now = datetime.now(UTC)
    return MetricPeriod(now.date(), now.date(), now)


async def total(database):
    count, _ = await MessageMetricRepository(database).read_count(today_period())
    return count or 0


async def test_duplicate_sends_and_concurrent_repositories_count_only_committed_messages(
    runtime_database,
):
    client, database = runtime_database
    server = uuid4()
    commands = [command(server) for _ in range(4)]
    before = await total(database)
    try:
        results = await asyncio.gather(
            *[MessageRepository(database, client).save_message(item) for item in commands]
        )
        assert len({result.id for result in results}) == 4
        assert await total(database) == before + 4
        repeated = await asyncio.gather(
            *[MessageRepository(database, client).save_message(commands[0]) for _ in range(4)]
        )
        assert {result.id for result in repeated} == {results[0].id}
        assert await total(database) == before + 4
    finally:
        await _cleanup_server(database, server)


async def test_failure_after_counter_write_rolls_back_message_event_and_aggregate(
    runtime_database, monkeypatch
):
    client, database = runtime_database
    repository = MessageRepository(database, client)
    item = command()
    before = await total(database)
    original = AsyncCollection.update_one

    async def fail_after_increment(collection, *args, **kwargs):
        result = await original(collection, *args, **kwargs)
        if collection.name == DAYS_COLLECTION:
            raise RuntimeError("abort after aggregate write")
        return result

    monkeypatch.setattr(AsyncCollection, "update_one", fail_after_increment)
    with pytest.raises(RuntimeError, match="abort after aggregate"):
        await repository.save_message(item)
    assert await total(database) == before
    assert await database.messages.count_documents({"server_id": item.server_id}) == 0
    assert await database.message_outbox.count_documents({"server_id": item.server_id}) == 0
    assert await database.channel_streams.count_documents({"server_id": item.server_id}) == 0


async def test_counts_survive_edit_redaction_channel_and_server_purge(runtime_database):
    client, database = runtime_database
    repository = MessageRepository(database, client)
    first = command()
    second = command(first.server_id)
    before = await total(database)
    try:
        sent = await repository.save_message(first)
        await repository.save_message(second)
        await repository.edit_message(
            EditMessageCommand(
                channel_id=first.channel_id,
                message_id=sent.id,
                author_id=first.author_id,
                content="Edited",
            )
        )
        await repository.delete_message(
            DeleteMessageCommand(
                channel_id=first.channel_id, message_id=sent.id, requester_id=first.author_id
            )
        )
        now = datetime.now(UTC)
        await ChannelDeletionHandler(repository).handle_channel_deletion(
            ChannelDeletedEventEnvelope(
                id=uuid4(),
                occurred_at=now,
                payload=ChannelDeletedNotificationPayload(
                    server_id=first.server_id,
                    channel_id=first.channel_id,
                    channel_name="test",
                    channel_kind="text",
                    access_version=1,
                    requested_by_user_id=uuid4(),
                    requested_at=now,
                ),
            )
        )
        assert await total(database) == before + 2
        await ServerDeletionHandler(repository).handle_server_deletion(
            _deletion_event(first.server_id)
        )
        assert await database.messages.count_documents({"server_id": first.server_id}) == 0
        assert await total(database) == before + 2
    finally:
        await _cleanup_server(database, first.server_id)


async def test_coverage_is_stable_and_untracked_days_are_not_zero(
    runtime_database, migration_database
):
    _, database = runtime_database
    before = await database[STATE_COLLECTION].find_one({"_id": "platform"})
    assert await run_migrations(migration_database[1]) == []
    assert await database[STATE_COLLECTION].find_one({"_id": "platform"}) == before
    first = before["started_at"].replace(tzinfo=UTC)
    day = first.date() - timedelta(days=2)
    reader = MessageMetricRepository(database)
    assert await reader.read_count(MetricPeriod(day, day, datetime.now(UTC))) == (None, first)
    assert await reader.daily_counts(day, day) == {}
    values = await reader.daily_counts(first.date(), datetime.now(UTC).date())
    assert all(isinstance(value, int) and value >= 0 for value in values.values())
    assert all(isinstance(key, type(day)) for key in values)


async def test_scoped_runtime_cannot_remove_history_or_rewrite_coverage(runtime_database):
    from pymongo.errors import OperationFailure

    _, database = runtime_database
    for operation in [
        lambda: database[DAYS_COLLECTION].delete_one({"_id": datetime(2000, 1, 1, tzinfo=UTC)}),
        lambda: database[STATE_COLLECTION].update_one(
            {"_id": "platform"}, {"$set": {"started_at": datetime.now(UTC)}}
        ),
    ]:
        with pytest.raises(OperationFailure) as caught:
            await operation()
        assert caught.value.code == 13
