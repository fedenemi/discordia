"""Exercise real private-message transactions, indexes and tombstones on test MongoDB."""

import asyncio
import os
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from bson.binary import UuidRepresentation
from bson.codec_options import CodecOptions
from pymongo.errors import OperationFailure

from app.core.health import _direct_index_readiness_problem
from app.db.migrations.runner import run_migrations
from app.modules.messages import direct_repository
from app.modules.messages.direct_repository import DirectRepository, pair_key
from app.modules.messages.direct_schemas import DirectDelete, DirectEdit, DirectSend
from app.modules.messages.direct_service import DirectError, DirectService

pytest_plugins = ["tests.integration.test_mongodb"]
pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        os.getenv("RUN_MONGODB_INTEGRATION_TESTS") != "1", reason="requires isolated MongoDB"
    ),
]


@pytest.fixture
async def direct_store(runtime_database, migration_database):
    client, database = runtime_database
    _, migration = migration_database
    await run_migrations(migration)
    store = DirectRepository(database, client)
    pairs = []
    yield store, database, pairs
    for users in pairs:
        row = await migration.direct_conversations.find_one({"pair_key": pair_key(*users)})
        if row is not None:
            # Pending push events would otherwise be leased by later outbox tests.
            await migration.message_outbox.delete_many({"payload.conversation_id": row["_id"]})
            await migration.direct_messages.delete_many({"conversation_id": row["_id"]})
            await migration.direct_conversations.delete_one({"_id": row["_id"]})


def send(recipient, content="Hello", attempt=None):
    return DirectSend(
        type="dm.send.v1",
        recipient_id=recipient,
        client_message_id=attempt or uuid4(),
        content=content,
    )


async def test_recent_activity_is_received_metadata_across_conversations_and_stable_pages(
    direct_store, migration_database
):
    store, database, pairs = direct_store
    _, migration = migration_database
    alice, bob, charlie = uuid4(), uuid4(), uuid4()
    pairs.extend([(alice, bob), (charlie, bob), (alice, charlie)])
    incoming = [await store.send(alice, send(bob)), await store.send(charlie, send(bob))]
    outgoing = await store.send(bob, send(alice))
    expired = await store.send(alice, send(bob))
    foreign = await store.send(alice, send(charlie))
    at = datetime.now(UTC).replace(microsecond=0) - timedelta(minutes=1)
    await migration.direct_messages.update_many(
        {"_id": {"$in": [item.id for item in incoming]}}, {"$set": {"created_at": at}}
    )
    await migration.direct_messages.update_one(
        {"_id": expired.id}, {"$set": {"created_at": at - timedelta(days=31)}}
    )
    await store.mutate(
        incoming[0].author_id,
        DirectDelete(
            type="dm.delete.v1",
            conversation_id=incoming[0].conversation_id,
            message_id=incoming[0].id,
        ),
    )
    first = await store.recent_activity(bob, 1, None)
    second = await store.recent_activity(bob, 1, first.next_cursor)
    expected = sorted((item.id for item in incoming), reverse=True)
    assert [first.items[0].id, second.items[0].id] == expected
    assert first.next_cursor == first.items[-1].id
    assert second.next_cursor is None
    assert first.lookback_days == 30
    for item in first.items + second.items:
        assert set(item.model_dump()) == {
            "id",
            "conversation_id",
            "author_id",
            "sequence",
            "created_at",
        }
    for cursor in (outgoing.id, foreign.id, expired.id, uuid4()):
        with pytest.raises(DirectError, match="invalid_request"):
            await store.recent_activity(bob, 25, cursor)
    assert (await store.recent_activity(uuid4(), 25, None)).items == []
    assert await _direct_index_readiness_problem(database) is None
    for boundary in (
        {},
        {
            "$or": [
                {"created_at": {"$lt": first.items[0].created_at}},
                {"created_at": first.items[0].created_at, "_id": {"$lt": first.items[0].id}},
            ]
        },
    ):
        plan = await database.command(
            {
                "explain": {
                    "find": "direct_messages",
                    "filter": {"recipient_id": bob, **boundary},
                    "sort": {"created_at": -1, "_id": -1},
                    "hint": "ix_direct_recipient_activity",
                    "limit": 26,
                },
                "verbosity": "queryPlanner",
            },
            codec_options=CodecOptions(uuid_representation=UuidRepresentation.STANDARD),
        )
        stages = _plan_stages(plan["queryPlanner"]["winningPlan"])
        assert "IXSCAN" in stages
        assert not stages.intersection({"SORT", "COLLSCAN"})


def _plan_stages(node):
    if isinstance(node, dict):
        own = {node["stage"]} if "stage" in node else set()
        return own.union(*(_plan_stages(value) for value in node.values()))
    if isinstance(node, list):
        return set().union(*(_plan_stages(value) for value in node))
    return set()


async def test_recent_activity_requires_the_owned_recipient_index(direct_store, migration_database):
    store, database, pairs = direct_store
    _, migration = migration_database
    alice, bob = uuid4(), uuid4()
    pairs.append((alice, bob))
    await store.send(alice, send(bob))
    await migration.direct_messages.drop_index("ix_direct_recipient_activity")
    try:
        problem = await _direct_index_readiness_problem(database)
        assert problem is not None and problem.startswith("direct_schema")
        with pytest.raises(OperationFailure):
            await store.recent_activity(bob, 25, None)
    finally:
        await migration.direct_messages.create_index(
            [("recipient_id", 1), ("created_at", -1), ("_id", -1)],
            name="ix_direct_recipient_activity",
        )
    assert await _direct_index_readiness_problem(database) is None


async def test_first_send_races_converge_and_replays_do_not_increment_sequences_or_metrics(
    direct_store,
):
    store, database, pairs = direct_store
    alice, bob = uuid4(), uuid4()
    pairs.append((alice, bob))
    assert await store.with_user(alice, bob) is None
    now = datetime.now(UTC).replace(hour=0, minute=0, second=0, microsecond=0)
    counter = await database.usage_metric_days.find_one({"_id": now})
    initial = counter["messages_sent"] if counter else 0
    first, second = await asyncio.gather(store.send(alice, send(bob)), store.send(bob, send(alice)))
    assert first.conversation_id == second.conversation_id
    assert sorted([first.sequence, second.sequence]) == [1, 2]
    attempt = uuid4()
    repeats = await asyncio.gather(
        store.send(alice, send(bob, attempt=attempt)), store.send(alice, send(bob, attempt=attempt))
    )
    assert repeats[0] == repeats[1]
    assert repeats[0].sequence == 3
    assert (await store.with_user(bob, alice)).last_sequence == 3
    counter = await database.usage_metric_days.find_one({"_id": now})
    assert counter["messages_sent"] == initial + 3
    for command in (send(bob, "different", attempt), send(uuid4(), attempt=attempt)):
        with pytest.raises(DirectError, match="conflict"):
            await store.send(alice, command)
    assert (await store.with_user(bob, alice)).last_sequence == 3
    assert await _direct_index_readiness_problem(database) is None


async def test_established_pair_rechecks_blocks_and_recovers_after_users_outage_or_unblock(
    direct_store,
):
    store, _, pairs = direct_store
    alice, bob = uuid4(), uuid4()
    pairs.append((alice, bob))
    users = AsyncMock()
    users.exists.return_value = True
    users.allows_contact.return_value = True
    service = DirectService(store, users)
    first, second = await asyncio.gather(
        service.send(alice, send(bob)), service.send(bob, send(alice))
    )
    assert first.conversation_id == second.conversation_id
    assert sorted((first.sequence, second.sequence)) == [1, 2]
    assert 1 <= users.exists.await_count <= 2
    assert users.allows_contact.await_count == 2

    users.reset_mock()
    users.allows_contact.side_effect = DirectError("unavailable")
    with pytest.raises(DirectError, match="unavailable"):
        await service.send(alice, send(bob))
    assert (await store.with_user(alice, bob)).last_sequence == 2

    users.reset_mock()
    users.allows_contact.side_effect = [False, True, True]
    with pytest.raises(DirectError, match="not_found"):
        await service.send(alice, send(bob))
    third = await service.send(bob, send(alice))
    fourth = await service.send(alice, send(bob))
    assert (third.sequence, fourth.sequence) == (3, 4)
    assert third.conversation_id == fourth.conversation_id == first.conversation_id
    users.exists.assert_not_awaited()

    unknown = uuid4()
    users.allows_contact.side_effect = None
    users.allows_contact.return_value = True
    users.exists.side_effect = DirectError("unavailable")
    with pytest.raises(DirectError, match="unavailable"):
        await service.send(alice, send(unknown))
    assert await store.with_user(alice, unknown) is None


async def test_failed_first_transaction_rolls_back_conversation_message_and_counter(
    direct_store, monkeypatch
):
    store, database, pairs = direct_store
    alice, bob = uuid4(), uuid4()
    pairs.append((alice, bob))

    async def fail_after_inserts(*_args):
        raise DirectError("unavailable")

    monkeypatch.setattr(
        "app.modules.messages.direct_repository.stage_global_send_count", fail_after_inserts
    )
    with pytest.raises(DirectError, match="unavailable"):
        await store.send(alice, send(bob))
    assert await store.with_user(alice, bob) is None
    assert await database.direct_messages.count_documents({"author_id": alice}) == 0


async def test_only_new_sends_commit_one_content_free_push_event(direct_store):
    store, database, pairs = direct_store
    alice, bob = uuid4(), uuid4()
    pairs.append((alice, bob))
    command = send(bob, "private text")
    first = await store.send(alice, command)
    replays = await asyncio.gather(store.send(alice, command), store.send(alice, command))
    assert replays == [first, first]
    reply = await store.send(bob, send(alice))
    await store.mutate(
        alice,
        DirectEdit(
            type="dm.edit.v1",
            conversation_id=first.conversation_id,
            message_id=first.id,
            content="Edited",
        ),
    )
    rows = (
        await database.message_outbox.find({"payload.conversation_id": first.conversation_id})
        .sort("payload.sequence", 1)
        .to_list(length=10)
    )
    assert [row["payload"]["message_id"] for row in rows] == [first.id, reply.id]
    assert rows[0]["payload"] == {
        "conversation_id": first.conversation_id,
        "message_id": first.id,
        "author_id": alice,
        "recipient_id": bob,
        "sequence": "1",
        "created_at": first.created_at,
    }
    assert rows[1]["payload"]["sequence"] == "2"
    for row in rows:
        assert row["event_type"] == "communications.direct_message_created.v1"
        assert row["status"] == "pending" and row["created_at"] == row["payload"]["created_at"]
        assert "server_id" not in row and "channel_id" not in row


async def test_failed_push_event_insert_rolls_back_the_whole_send(direct_store, monkeypatch):
    store, database, pairs = direct_store
    alice, bob = uuid4(), uuid4()
    pairs.append((alice, bob))
    original = direct_repository._created_event
    now = datetime.now(UTC).replace(hour=0, minute=0, second=0, microsecond=0)
    counter = await database.usage_metric_days.find_one({"_id": now})
    initial = counter["messages_sent"] if counter else 0

    def leaking_event(message):
        event = original(message)
        event["payload"]["content"] = message["content"]
        return event

    monkeypatch.setattr(direct_repository, "_created_event", leaking_event)
    with pytest.raises(DirectError, match="unavailable"):
        await store.send(alice, send(bob))
    assert await store.with_user(alice, bob) is None
    assert await database.direct_messages.count_documents({"author_id": alice}) == 0
    assert await database.message_outbox.count_documents({"payload.author_id": alice}) == 0
    counter = await database.usage_metric_days.find_one({"_id": now})
    assert (counter["messages_sent"] if counter else 0) == initial


async def test_author_mutations_revision_order_tombstones_and_original_attempt_replay(direct_store):
    store, database, pairs = direct_store
    alice, bob = uuid4(), uuid4()
    pairs.append((alice, bob))
    command = send(bob)
    saved = await store.send(alice, command)
    assert await store.send(alice, command) == saved
    directory = AsyncMock()
    directory.exists.side_effect = DirectError("unavailable")
    service = DirectService(store, directory)
    assert await service.send(alice, command) == saved
    with pytest.raises(DirectError, match="conflict"):
        await service.send(alice, command.model_copy(update={"recipient_id": uuid4()}))
    directory.exists.assert_not_called()
    edit = DirectEdit(
        type="dm.edit.v1",
        conversation_id=saved.conversation_id,
        message_id=saved.id,
        content="Edited",
    )
    for foreign in (bob, uuid4()):
        with pytest.raises(DirectError, match="not_found"):
            await store.mutate(foreign, edit)
    changes = await asyncio.gather(store.mutate(alice, edit), store.mutate(alice, edit))
    assert sorted(change.revision for change in changes) == [1, 2]
    delete = DirectDelete(
        type="dm.delete.v1", conversation_id=saved.conversation_id, message_id=saved.id
    )
    tombstones = await asyncio.gather(store.mutate(alice, delete), store.mutate(alice, delete))
    assert tombstones[0] == tombstones[1]
    assert tombstones[0].revision == 3 and tombstones[0].content is None
    assert tombstones[0].sequence == saved.sequence
    assert (await store.send(alice, command)) == tombstones[0]
    with pytest.raises(DirectError, match="not_found"):
        await store.mutate(alice, edit)
    row = await database.direct_messages.find_one({"_id": saved.id})
    assert row["content"] is None
    page = await store.history(saved.conversation_id, 0, None, 50)
    assert page.items == [tombstones[0]]
    assert page.through == 1
    with pytest.raises(OperationFailure) as denied:
        await database.direct_messages.delete_one({"_id": saved.id})
    assert denied.value.code == 13


async def test_recovery_has_finite_bound_and_conversation_pages_are_participant_scoped(
    direct_store,
):
    store, _, pairs = direct_store
    alice, bob, outsider = uuid4(), uuid4(), uuid4()
    pairs.append((alice, bob))
    messages = [await store.send(alice, send(bob)) for _ in range(3)]
    page = await store.history(messages[0].conversation_id, 0, None, 2)
    assert page.has_more and page.through == 3 and page.next_cursor == 2
    await store.send(bob, send(alice))
    tail = await store.history(messages[0].conversation_id, page.next_cursor, page.through, 2)
    assert [item.sequence for item in tail.items] == [3]
    assert not tail.has_more
    for after, through in ((5, None), (0, 5), (3, 2)):
        with pytest.raises(DirectError, match="invalid_request"):
            await store.history(messages[0].conversation_id, after, through, 50)
    assert (await store.conversations(outsider, 50, None)).items == []
    page = await store.conversations(bob, 50, None)
    assert messages[0].conversation_id in [item.id for item in page.items]
    with pytest.raises(DirectError, match="invalid_request"):
        await store.conversations(outsider, 50, messages[0].conversation_id)
