"""Exercise real MongoDB reaction transactions, history snapshots and lifecycle races."""

import asyncio
import os
from uuid import uuid4

import pytest
from pymongo.errors import DuplicateKeyError, OperationFailure

from app.core.health import _schema_readiness_problem
from app.db.migrations.runner import run_migrations
from app.db.migrations.versions.v0007_moderator_deletion_audit import (
    MESSAGES_VALIDATOR as AUDITED_MESSAGES_VALIDATOR,
)
from app.db.migrations.versions.v0008_message_reactions import (
    REACTIONS_VALIDATOR as V8_REACTIONS_VALIDATOR,
)
from app.db.migrations.versions.v0008_message_reactions import upgrade
from app.db.migrations.versions.v0014_custom_emoji_reactions import (
    REACTIONS_VALIDATOR as CURRENT_REACTIONS_VALIDATOR,
)
from app.modules.messages.deletion import ChannelDeletionHandler, ServerDeletionHandler
from app.modules.messages.exceptions import (
    ChannelStreamFencedError,
    MessageNotFoundError,
    ServerStreamFencedError,
)
from app.modules.messages.reaction_repository import ReactionRepository
from app.modules.messages.reaction_schemas import ReactionCommand
from app.modules.messages.repository import MessageRepository
from app.modules.messages.schemas import DeleteMessageCommand, SendMessageCommand
from tests.integration.test_mongodb import _message_document

pytest_plugins = ["tests.integration.test_mongodb"]
pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        os.getenv("RUN_MONGODB_INTEGRATION_TESTS") != "1",
        reason="requires isolated MongoDB replica set",
    ),
]


@pytest.fixture
async def reaction_data(runtime_database):
    client, db = runtime_database
    repo = MessageRepository(db, client)
    server, channel, user = uuid4(), uuid4(), uuid4()
    message = await repo.save_message(
        SendMessageCommand(
            server_id=server,
            channel_id=channel,
            author_id=user,
            client_message_id=uuid4(),
            content="reaction target",
        )
    )
    command = ReactionCommand(
        type="add_reaction",
        request_id=uuid4(),
        channel_id=channel,
        message_id=message.id,
        emoji={"kind": "unicode", "value": "👍"},
    )
    try:
        yield db, repo, ReactionRepository(db, client), command, server, user
    finally:
        for collection in [
            "message_reactions",
            "messages",
            "message_outbox",
            "channel_streams",
            "server_streams",
            "server_metric_days",
            "server_activity_days",
        ]:
            await db[collection].delete_many({"server_id": server})
        await db.server_streams.delete_one({"_id": server})


async def test_idempotency_identity_and_personalized_history(reaction_data):
    db, repo, writer, cmd, server, user = reaction_data
    first = await writer.mutate(cmd, user, server)
    again = await writer.mutate(cmd, user, server)
    assert first == again and first.reactions_revision == 1 and first.count == 1
    other = uuid4()
    await writer.mutate(cmd, other, server)
    mine = await repo.get_channel_history(cmd.channel_id, user_id=user)
    theirs = await repo.get_channel_history(cmd.channel_id, user_id=uuid4())
    assert mine.items[0].reactions[0].count == 2
    assert mine.items[0].reactions[0].reacted_by_me
    assert not theirs.items[0].reactions[0].reacted_by_me
    assert mine.items[0].revision == 0 and mine.items[0].reactions_revision == 2
    removed = await writer.mutate(cmd.model_copy(update={"type": "remove_reaction"}), user, server)
    repeated = await writer.mutate(cmd.model_copy(update={"type": "remove_reaction"}), user, server)
    assert removed == repeated and removed.count == 1 and removed.reactions_revision == 3
    assert not removed.reacted_by_user
    row = await db.message_reactions.find_one({"message_id": cmd.message_id})
    with pytest.raises(DuplicateKeyError):
        await db.message_reactions.insert_one({**row, "_id": uuid4()})


async def test_concurrent_replays_users_and_opposite_states(reaction_data):
    db, repo, writer, cmd, server, user = reaction_data
    results = await asyncio.gather(*(writer.mutate(cmd, user, server) for _ in range(5)))
    assert {r.reactions_revision for r in results} == {1}
    users = [uuid4() for _ in range(4)]
    await asyncio.gather(*(writer.mutate(cmd, u, server) for u in users))
    assert await db.message_reactions.count_documents({"message_id": cmd.message_id}) == 5
    opposite = cmd.model_copy(update={"type": "remove_reaction"})
    changes = await asyncio.gather(
        writer.mutate(opposite, user, server), writer.mutate(cmd, user, server)
    )
    latest = max(changes, key=lambda r: r.reactions_revision)
    assert (
        bool(await db.message_reactions.find_one({"message_id": cmd.message_id, "user_id": user}))
        == latest.reacted_by_user
    )
    page = await repo.get_channel_history(cmd.channel_id, user_id=user)
    assert page.items[0].reactions_revision == latest.reactions_revision
    assert page.items[0].reactions[0].count == latest.count


@pytest.mark.parametrize("scope", ["message", "moderator", "channel", "server"])
async def test_reaction_race_with_terminal_deletion_leaves_no_orphans(reaction_data, scope):
    db, repo, writer, cmd, server, user = reaction_data
    await writer.mutate(cmd, user, server)
    if scope in {"message", "moderator"}:
        delete = repo.delete_message(
            DeleteMessageCommand(
                channel_id=cmd.channel_id,
                message_id=cmd.message_id,
                requester_id=user if scope == "message" else uuid4(),
            )
        )
    elif scope == "channel":
        delete = ChannelDeletionHandler(repo).execute_purge(cmd.channel_id, server, uuid4())
    else:
        delete = ServerDeletionHandler(repo).execute_purge(server, uuid4())
    outcomes = await asyncio.gather(
        writer.mutate(cmd, uuid4(), server), delete, return_exceptions=True
    )
    assert outcomes[1] is None or not isinstance(outcomes[1], Exception)
    assert not await db.message_reactions.find_one({"server_id": server})
    if scope == "moderator":
        tombstone = await db.messages.find_one({"_id": cmd.message_id})
        assert tombstone["deleted_by_user_id"] != user
        assert (
            await db.message_outbox.count_documents(
                {
                    "_id": tombstone["moderation_event_id"],
                    "event_type": "communications.message_deleted_by_moderator.v1",
                }
            )
            == 1
        )
    with pytest.raises((MessageNotFoundError, ChannelStreamFencedError, ServerStreamFencedError)):
        await writer.mutate(cmd, user, server)


async def test_wrong_scope_rolls_back_guards_and_membership(reaction_data):
    db, repo, writer, cmd, server, user = reaction_data
    before = await db.channel_streams.find_one({"_id": cmd.channel_id})
    with pytest.raises(MessageNotFoundError):
        await writer.mutate(cmd, user, uuid4())
    assert await db.channel_streams.find_one({"_id": cmd.channel_id}) == before
    assert await db.message_reactions.count_documents({"server_id": server}) == 0


async def test_migration_replay_preserves_documents_and_readiness_requires_unique_index(
    migration_database,
):
    client, db = migration_database
    await run_migrations(db)
    server, channel = uuid4(), uuid4()
    legacy = _message_document(server_id=server, channel_id=channel)
    audit_tombstone = {
        **_message_document(server_id=server, channel_id=uuid4()),
        "content": None,
        "deleted_at": legacy["created_at"],
        "revision": 1,
        "deleted_by_user_id": uuid4(),
        "moderation_event_id": uuid4(),
    }
    options = await db.command({"listCollections": 1, "filter": {"name": "messages"}})
    original_validator = options["cursor"]["firstBatch"][0]["options"]["validator"]
    await db.messages.insert_one(legacy)
    await db.messages.insert_one(audit_tombstone)
    try:
        await db.command({"collMod": "messages", "validator": AUDITED_MESSAGES_VALIDATOR})
        await db.command({"collMod": "message_reactions", "validator": V8_REACTIONS_VALIDATOR})
        before = await db.messages.find_one({"_id": legacy["_id"]})
        await upgrade(db)
        await upgrade(db)
        assert await db.messages.find_one({"_id": legacy["_id"]}) == before
        assert await db.messages.find_one({"_id": audit_tombstone["_id"]}) == audit_tombstone
        await db.messages.update_one(
            {"_id": audit_tombstone["_id"]}, {"$set": {"reactions_revision": 1}}
        )
        assert await _schema_readiness_problem(db) is None
        await db.message_reactions.drop_index("uq_message_user_emoji")
        assert (await _schema_readiness_problem(db)).startswith("reactions_schema")
        await upgrade(db)
        assert await _schema_readiness_problem(db) is None
        bad = {"_id": uuid4(), "server_id": server}
        with pytest.raises(OperationFailure):
            await db.message_reactions.insert_one(bad)
    finally:
        await db.messages.delete_many({"_id": {"$in": [legacy["_id"], audit_tombstone["_id"]]}})
        await db.command({"collMod": "message_reactions", "validator": V8_REACTIONS_VALIDATOR})
        await upgrade(db)
        # Restore the initial validators so later tests retain the current schema.
        await db.command({"collMod": "messages", "validator": original_validator})
        await db.command({"collMod": "message_reactions", "validator": CURRENT_REACTIONS_VALIDATOR})


async def test_history_snapshot_cannot_mix_old_revision_with_new_reactions(
    reaction_data, monkeypatch
):
    from app.modules.messages.history_repository import HistoryRepository

    db, repo, writer, cmd, server, user = reaction_data
    reader = HistoryRepository(db, db.client)
    original = reader._summaries

    async def mutate_between_page_and_summary(channel, ids, recipient, session):
        await writer.mutate(cmd, user, server)
        return await original(channel, ids, recipient, session)

    monkeypatch.setattr(reader, "_summaries", mutate_between_page_and_summary)
    page = await reader.read(cmd.channel_id, user, None, 50)
    assert page.items[0].reactions_revision == 0
    assert page.items[0].reactions == []
    current = await repo.get_channel_history(cmd.channel_id, user_id=user)
    assert current.items[0].reactions_revision == 1 and current.items[0].reactions[0].count == 1


async def test_partial_membership_write_rolls_back_with_revision_and_guards(
    reaction_data, monkeypatch
):
    from app.modules.messages.reaction_service import ReactionUnavailable

    db, repo, writer, cmd, server, user = reaction_data
    before = await db.channel_streams.find_one({"_id": cmd.channel_id})
    original = writer._set_presence

    async def fail_after_membership(*args):
        await original(*args)
        raise OperationFailure("forced validation rejection", code=121)

    monkeypatch.setattr(writer, "_set_presence", fail_after_membership)
    with pytest.raises(ReactionUnavailable):
        await writer.mutate(cmd, user, server)
    assert not await db.message_reactions.find_one({"message_id": cmd.message_id})
    assert (await db.messages.find_one({"_id": cmd.message_id})).get("reactions_revision", 0) == 0
    assert await db.channel_streams.find_one({"_id": cmd.channel_id}) == before


async def test_channel_receipt_waits_for_bounded_reaction_cleanup(reaction_data):
    db, repo, writer, cmd, server, user = reaction_data
    await writer.mutate(cmd, user, server)
    row = await db.message_reactions.find_one({"message_id": cmd.message_id})
    await db.message_reactions.insert_many(
        [{**row, "_id": uuid4(), "user_id": uuid4()} for _ in range(500)]
    )
    deletion = uuid4()
    await repo.fence_channel_stream(cmd.channel_id, server, deletion)
    with pytest.raises(RuntimeError, match="reactions"):
        await repo.finalize_channel_purge(cmd.channel_id, server, deletion, uuid4())
    assert await repo.purge_channel_messages_batch(cmd.channel_id, server) == 500
    assert await repo.purge_channel_messages_batch(cmd.channel_id, server) == 1
    assert await db.messages.find_one({"_id": cmd.message_id})
    await ChannelDeletionHandler(repo).execute_purge(cmd.channel_id, server, deletion)
    assert not await db.message_reactions.find_one({"server_id": server})
    assert await db.message_outbox.find_one(
        {"channel_id": cmd.channel_id, "event_type": "communications.channel_history_deleted.v1"}
    )


async def test_moderator_deletion_rollback_and_replays_preserve_reactions_and_audit(
    reaction_data, monkeypatch
):
    db, repo, writer, cmd, server, user = reaction_data
    await writer.mutate(cmd, user, server)
    moderator = uuid4()
    deletion = DeleteMessageCommand(
        channel_id=cmd.channel_id, message_id=cmd.message_id, requester_id=moderator
    )
    build_audit = repo._build_moderator_deletion_outbox_document

    def invalid_audit(**kwargs):
        document = build_audit(**kwargs)
        document["payload"]["content"] = "must be rejected"
        return document

    monkeypatch.setattr(repo, "_build_moderator_deletion_outbox_document", invalid_audit)
    before = await db.messages.find_one({"_id": cmd.message_id})
    with pytest.raises(OperationFailure) as failure:
        await repo.delete_message(deletion)
    assert failure.value.code == 121
    assert await db.messages.find_one({"_id": cmd.message_id}) == before
    assert await db.message_reactions.count_documents({"message_id": cmd.message_id}) == 1
    assert (
        await db.message_outbox.count_documents(
            {"server_id": server, "event_type": "communications.message_deleted_by_moderator.v1"}
        )
        == 0
    )

    monkeypatch.setattr(repo, "_build_moderator_deletion_outbox_document", build_audit)
    first = await repo.delete_message(deletion)
    tombstone = await db.messages.find_one({"_id": cmd.message_id})
    replay = await repo.delete_message(deletion.model_copy(update={"requester_id": uuid4()}))
    assert replay == first
    assert await db.messages.find_one({"_id": cmd.message_id}) == tombstone
    assert tombstone["deleted_by_user_id"] == moderator
    assert await db.message_reactions.count_documents({"message_id": cmd.message_id}) == 0
    assert (
        await db.message_outbox.count_documents(
            {"server_id": server, "event_type": "communications.message_deleted_by_moderator.v1"}
        )
        == 1
    )


async def test_custom_emoji_keeps_captured_name_through_history_and_removal(reaction_data):
    """Custom memberships store the Servers name; removal later needs no Servers lookup."""
    db, repo, writer, cmd, server, user = reaction_data
    emoji_id = uuid4()
    custom = ReactionCommand.model_validate(
        {**cmd.model_dump(), "emoji": {"kind": "custom", "id": emoji_id}}
    )
    added = await writer.mutate(custom, user, server, "party_cat")
    assert added.emoji.name == "party_cat" and added.count == 1
    row = await db.message_reactions.find_one({"message_id": cmd.message_id})
    assert row["emoji_key"] == f"custom:{emoji_id}" and row["emoji_name"] == "party_cat"
    page = await repo.get_channel_history(cmd.channel_id, user_id=user)
    summary = page.items[0].reactions[0]
    assert summary.emoji.model_dump(mode="json") == {
        "kind": "custom",
        "id": str(emoji_id),
        "name": "party_cat",
    }
    remove = custom.model_copy(update={"type": "remove_reaction"})
    removed = await writer.mutate(remove, user, server)
    assert removed.count == 0 and removed.emoji.name == "party_cat"
    with pytest.raises(MessageNotFoundError):
        await writer.mutate(remove, user, server)
    with pytest.raises(OperationFailure):
        await db.message_reactions.insert_one({**row, "_id": uuid4(), "emoji_name": None})
    unnamed = {key: value for key, value in row.items() if key != "emoji_name"}
    with pytest.raises(OperationFailure):
        await db.message_reactions.insert_one({**unnamed, "_id": uuid4(), "user_id": uuid4()})
