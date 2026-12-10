"""Exercise server accounting against actual replica-set transactions and purges."""

import asyncio
import os
from datetime import UTC, datetime, time, timedelta
from uuid import uuid4

import pytest
from pymongo.asynchronous.collection import AsyncCollection
from pymongo.errors import OperationFailure

from app.core.metrics import MetricPeriod
from app.modules.messages.deletion import ServerDeletionHandler
from app.modules.messages.metrics import MessageMetricRepository
from app.modules.messages.repository import MessageRepository
from app.modules.messages.server_metrics import ACTIVITY, SERVER_DAYS, STATE, ServerMetricRepository
from tests.integration.test_global_metrics import command, today_period
from tests.integration.test_server_deletion_integration import _cleanup_server, _deletion_event

pytest_plugins = ["tests.integration.test_mongodb"]
pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        os.getenv("RUN_MONGODB_INTEGRATION_TESTS") != "1",
        reason="requires isolated MongoDB replica set",
    ),
]


async def test_concurrent_sends_replays_and_observations_keep_exact_server_totals(runtime_database):
    client, database = runtime_database
    server, author = uuid4(), uuid4()
    sends = [command(server).model_copy(update={"author_id": author}) for _ in range(4)]
    repository = ServerMetricRepository(database, client)
    try:
        await asyncio.gather(
            *[MessageRepository(database, client).save_message(send) for send in sends]
        )
        await asyncio.gather(
            *[MessageRepository(database, client).save_message(sends[0]) for _ in range(3)]
        )
        await asyncio.gather(*[repository.record_activity(server, author) for _ in range(3)])
        result = await repository.read(server, today_period())
        assert result.messages_sent.count == 4
        assert result.active_members.count == 1
        assert len(result.active_members.daily) == 1
    finally:
        await _cleanup_server(database, server)
        await database[SERVER_DAYS].delete_many({"server_id": server})
        await database[ACTIVITY].delete_many({"server_id": server})


async def test_active_users_are_distinct_across_days_in_the_database(runtime_database):
    client, database = runtime_database
    server, author = uuid4(), uuid4()
    first = datetime.combine(datetime.now(UTC).date(), time.min, UTC)
    second = first + timedelta(days=1)
    try:
        await database[ACTIVITY].insert_many(
            [{"server_id": server, "user_id": author, "day": day} for day in [first, second]]
        )
        period = MetricPeriod(first.date(), second.date(), second + timedelta(hours=23))
        result = await ServerMetricRepository(database, client).read(server, period)
        assert result.active_members.count == 1
        assert [row.count for row in result.active_members.daily] == [1, 1]
    finally:
        await database[ACTIVITY].delete_many({"server_id": server})


async def test_failure_after_scoped_increment_rolls_back_both_counters_and_message(
    runtime_database, monkeypatch
):
    client, database = runtime_database
    send = command()
    before, _ = await MessageMetricRepository(database).read_count(today_period())
    original = AsyncCollection.update_one

    async def fail_after_counter(collection, *args, **kwargs):
        result = await original(collection, *args, **kwargs)
        if collection.name == SERVER_DAYS:
            raise RuntimeError("test transaction rollback")
        return result

    monkeypatch.setattr(AsyncCollection, "update_one", fail_after_counter)
    with pytest.raises(RuntimeError, match="test transaction rollback"):
        await MessageRepository(database, client).save_message(send)
    assert await database.messages.count_documents({"server_id": send.server_id}) == 0
    assert await database[SERVER_DAYS].count_documents({"server_id": send.server_id}) == 0
    assert (await MessageMetricRepository(database).read_count(today_period()))[0] == before


async def test_terminal_purge_removes_scoped_facts_and_retains_global_send_history(
    runtime_database,
):
    client, database = runtime_database
    send = command()
    repository = MessageRepository(database, client)
    await repository.save_message(send)
    before, _ = await MessageMetricRepository(database).read_count(today_period())
    event = _deletion_event(send.server_id)
    await ServerDeletionHandler(repository).handle_server_deletion(event)
    for collection in [SERVER_DAYS, ACTIVITY]:
        assert await database[collection].count_documents({"server_id": send.server_id}) == 0
    assert (await MessageMetricRepository(database).read_count(today_period()))[0] == before
    from app.modules.messages.exceptions import ServerStreamFencedError

    with pytest.raises(ServerStreamFencedError):
        await ServerMetricRepository(database, client).record_activity(
            send.server_id, send.author_id
        )
    await _cleanup_server(database, send.server_id)


async def test_first_foreground_reads_across_instances_deduplicate_multiple_devices(
    runtime_database,
):
    client, database = runtime_database
    server, first, second = uuid4(), uuid4(), uuid4()
    try:
        await asyncio.gather(
            ServerMetricRepository(database, client).record_activity(server, first),
            ServerMetricRepository(database, client).record_activity(server, first),
            ServerMetricRepository(database, client).record_activity(server, second),
        )
        result = await ServerMetricRepository(database, client).read(server, today_period())
        assert result.active_members.count == 2
        assert result.active_members.daily[0].count == 2
        assert result.messages_sent.count == 0
    finally:
        await _cleanup_server(database, server)
        await database[ACTIVITY].delete_many({"server_id": server})


async def test_runtime_role_cannot_rewrite_server_coverage(runtime_database):
    _, database = runtime_database
    with pytest.raises(OperationFailure) as caught:
        await database[STATE].update_one(
            {"_id": "server"}, {"$set": {"started_at": datetime.now(UTC)}}
        )
    assert caught.value.code == 13
