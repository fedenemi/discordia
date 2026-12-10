"""Check transaction/lease races with real MongoDB, keeping provider I/O separate."""

import asyncio
import os
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest

from app.core.health import _attachment_index_readiness_problem
from app.db.migrations.runner import run_migrations
from app.db.migrations.versions.v0014_message_attachments import upgrade
from app.modules.attachments.cleanup import AttachmentCleanup
from app.modules.attachments.repository import AttachmentRepository
from app.modules.messages.attachment_schemas import AttachmentReservation
from app.modules.messages.direct_repository import DirectRepository
from app.modules.messages.direct_schemas import DirectDelete, DirectEdit, DirectSend
from app.modules.messages.exceptions import MessageValidationError
from app.modules.messages.repository import MessageRepository
from app.modules.messages.schemas import (
    DeleteMessageCommand,
    EditMessageCommand,
    SendMessageCommand,
)

pytest_plugins = ["tests.integration.test_mongodb"]
pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        os.getenv("RUN_MONGODB_INTEGRATION_TESTS") != "1",
        reason="requires isolated MongoDB",
    ),
]


@pytest.fixture
async def attachment_db(migration_database, runtime_database):
    _, migration = migration_database
    _, database = runtime_database
    await run_migrations(migration)
    owner = uuid4()
    yield database, migration, owner
    rows = await migration.messages.find({"author_id": owner}).to_list(length=100)
    reservations = await migration.message_attachments.find({"owner_id": owner}).to_list(length=100)
    rows += [row for row in reservations if row["channel_id"] is not None]
    for row in rows:
        await migration.message_outbox.delete_many({"channel_id": row["channel_id"]})
        await migration.channel_streams.delete_one({"_id": row["channel_id"]})
        await migration.server_streams.delete_one({"_id": row["server_id"]})
    await migration.messages.delete_many({"author_id": owner})
    # Pending direct-message push events would otherwise be leased by later outbox tests.
    await migration.message_outbox.delete_many({"payload.author_id": owner})
    await migration.direct_messages.delete_many({"author_id": owner})
    await migration.direct_conversations.delete_many({"participants": owner})
    await migration.message_attachments.delete_many({"owner_id": owner})


async def ready(db, owner, attempt, channel=None, recipient=None, server=None):
    repository = AttachmentRepository(db)
    request = AttachmentReservation(
        id=uuid4(),
        client_message_id=attempt,
        channel_id=channel,
        recipient_id=recipient,
        filename="a.pdf",
        content_type="application/pdf",
        size=5,
        sha256="a" * 64,
    )
    row = await repository.reserve(owner, request, server, "local")
    claimed = await repository.claim_upload(row)
    await repository.ready(claimed)
    return row


@pytest.mark.parametrize("private", [False, True])
async def test_concurrent_send_and_retry_attach_once(attachment_db, private):
    db, _, owner = attachment_db
    attempt, recipient, server, channel = (uuid4() for _ in range(4))
    row = await ready(
        db,
        owner,
        attempt,
        recipient=recipient if private else None,
        channel=None if private else channel,
        server=None if private else server,
    )
    if private:
        repository = DirectRepository(db)
        command = DirectSend(
            type="dm.send.v1",
            recipient_id=recipient,
            client_message_id=attempt,
            attachment_ids=[row["_id"]],
        )

        async def send():
            return await repository.send(owner, command)

        messages = db.direct_messages
    else:
        repository = MessageRepository(db)
        command = SendMessageCommand(
            server_id=server,
            channel_id=channel,
            author_id=owner,
            client_message_id=attempt,
            attachment_ids=[row["_id"]],
        )

        async def send():
            return await repository.save_message(command)

        messages = db.messages
    results = await asyncio.gather(*(send() for _ in range(4)))
    assert len({message.id for message in results}) == 1
    assert all(message.sequence == 1 and len(message.attachments) == 1 for message in results)
    assert await messages.count_documents({"author_id": owner}) == 1
    push_events = await db.message_outbox.count_documents(
        {"event_type": "communications.direct_message_created.v1", "payload.author_id": owner}
    )
    assert push_events == (1 if private else 0)
    assert (await AttachmentRepository(db).owned(row["_id"], owner))["state"] == "attached"
    assert (await send()).id == results[0].id
    command = command.model_copy(update={"attachment_ids": [], "content": "changed"})
    from app.modules.messages.direct_service import DirectError

    with pytest.raises((MessageValidationError, DirectError)):
        await send()


@pytest.mark.parametrize("invalid", ["owner", "attempt", "destination", "expired", "reserved"])
async def test_invalid_reference_rolls_back_message_and_sequence(attachment_db, invalid):
    db, migration, owner = attachment_db
    attempt, server, channel = uuid4(), uuid4(), uuid4()
    row = await ready(db, owner, attempt, channel=channel, server=server)
    changes = {
        "owner": {"owner_id": uuid4()},
        "attempt": {"client_message_id": uuid4()},
        "destination": {"channel_id": uuid4()},
        "expired": {"expires_at": datetime.now(UTC) - timedelta(seconds=1)},
        "reserved": {"state": "reserved"},
    }[invalid]
    await migration.message_attachments.update_one({"_id": row["_id"]}, {"$set": changes})
    command = SendMessageCommand(
        server_id=server,
        channel_id=channel,
        author_id=owner,
        client_message_id=attempt,
        attachment_ids=[row["_id"]],
    )
    with pytest.raises(MessageValidationError):
        await MessageRepository(db).save_message(command)
    assert await db.messages.count_documents({"channel_id": channel}) == 0
    assert await db.channel_streams.find_one({"_id": channel}) is None
    # Restore ownership so the fixture can remove only its own records.
    await migration.message_attachments.update_one(
        {"_id": row["_id"]}, {"$set": {"owner_id": owner}}
    )


@pytest.mark.parametrize("private", [False, True])
async def test_empty_edit_keeps_files_and_delete_stages_cleanup(attachment_db, private):
    db, _, owner = attachment_db
    attempt, recipient, server, channel = (uuid4() for _ in range(4))
    row = await ready(
        db,
        owner,
        attempt,
        recipient=recipient if private else None,
        channel=None if private else channel,
        server=None if private else server,
    )
    if private:
        repository = DirectRepository(db)
        result = await repository.send(
            owner,
            DirectSend(
                type="dm.send.v1",
                recipient_id=recipient,
                client_message_id=attempt,
                content="text",
                attachment_ids=[row["_id"]],
            ),
        )
        result = await repository.mutate(
            owner,
            DirectEdit(
                type="dm.edit.v1",
                conversation_id=result.conversation_id,
                message_id=result.id,
                content="",
            ),
        )
        result = await repository.mutate(
            owner,
            DirectDelete(
                type="dm.delete.v1", conversation_id=result.conversation_id, message_id=result.id
            ),
        )
    else:
        repository = MessageRepository(db)
        result = await repository.save_message(
            SendMessageCommand(
                server_id=server,
                channel_id=channel,
                author_id=owner,
                client_message_id=attempt,
                content="text",
                attachment_ids=[row["_id"]],
            )
        )
        result = await repository.edit_message(
            EditMessageCommand(
                channel_id=channel, message_id=result.id, author_id=owner, content=""
            )
        )
        result = await repository.delete_message(
            DeleteMessageCommand(channel_id=channel, message_id=result.id, requester_id=owner)
        )
    assert result.content is None and result.attachments == []
    assert (await AttachmentRepository(db).owned(row["_id"], owner))["state"] == "cleanup"


async def test_shared_cleanup_leases_and_restart(attachment_db):
    db, migration, owner = attachment_db
    row = await ready(db, owner, uuid4(), recipient=uuid4())
    await migration.message_attachments.update_one(
        {"_id": row["_id"]},
        {
            "$set": {
                "expires_at": datetime.now(UTC) - timedelta(seconds=1),
            }
        },
    )
    from unittest.mock import AsyncMock

    storage = AsyncMock(provider="local")
    storage.provider = "local"
    one, two = (
        AttachmentCleanup(AttachmentRepository(db), storage),
        AttachmentCleanup(AttachmentRepository(db), storage),
    )
    await asyncio.gather(one.process_one(), two.process_one())
    assert storage.delete.await_count == 1
    assert (await AttachmentRepository(db).owned(row["_id"], owner))["state"] == "deleted"
    # Simulate process death after claiming cleanup; a second instance takes over expiry.
    await migration.message_attachments.update_one(
        {"_id": row["_id"]},
        {
            "$set": {
                "state": "cleanup",
                "lease_id": uuid4(),
                "lease_until": datetime.now(UTC) - timedelta(seconds=1),
            }
        },
    )
    await two.process_one()
    assert storage.delete.await_count == 2


async def test_readiness_rejects_missing_attachment_index(attachment_db):
    db, migration, _ = attachment_db
    assert await _attachment_index_readiness_problem(db) is None
    try:
        await migration.message_attachments.drop_index("ix_attachment_lifecycle")
        assert await _attachment_index_readiness_problem(db) == "attachment_schema"
    finally:
        await upgrade(migration)


async def test_cancellation_and_send_compete_without_partial_message(attachment_db):
    db, _, owner = attachment_db
    attempt, server, channel = uuid4(), uuid4(), uuid4()
    row = await ready(db, owner, attempt, channel=channel, server=server)
    command = SendMessageCommand(
        server_id=server,
        channel_id=channel,
        author_id=owner,
        client_message_id=attempt,
        attachment_ids=[row["_id"]],
    )
    results = await asyncio.gather(
        MessageRepository(db).save_message(command),
        AttachmentRepository(db).cancel(row["_id"], owner),
        return_exceptions=True,
    )
    current = await AttachmentRepository(db).owned(row["_id"], owner)
    assert not all(isinstance(result, Exception) for result in results)
    count = await db.messages.count_documents({"channel_id": channel})
    assert (current["state"], count) in {("attached", 1), ("cleanup", 0)}


async def test_outbox_failure_rolls_back_association_and_purge_keeps_intent(attachment_db):
    db, _, owner = attachment_db
    attempt, server, channel = uuid4(), uuid4(), uuid4()
    row = await ready(db, owner, attempt, channel=channel, server=server)
    command = SendMessageCommand(
        server_id=server,
        channel_id=channel,
        author_id=owner,
        client_message_id=attempt,
        attachment_ids=[row["_id"]],
    )
    from pymongo.errors import OperationFailure

    class BrokenOutbox(MessageRepository):
        @staticmethod
        def _build_outbox_document(*args):
            return {"_id": uuid4(), "invalid": True}

    with pytest.raises(OperationFailure):
        await BrokenOutbox(db).save_message(command)
    assert (await AttachmentRepository(db).owned(row["_id"], owner))["state"] == "ready"
    assert await db.messages.count_documents({"channel_id": channel}) == 0
    await MessageRepository(db).save_message(command)
    from app.modules.attachments.repository import stage_scope_cleanup

    assert await stage_scope_cleanup(db, {"server_id": server}) == 1
    await db.messages.delete_many({"channel_id": channel})
    current = await AttachmentRepository(db).owned(row["_id"], owner)
    assert current["state"] == "cleanup" and current["object_id"] == row["object_id"]


@pytest.mark.parametrize("server_purge", [False, True])
async def test_scope_purges_retire_files_before_forgetting_messages(attachment_db, server_purge):
    db, _, owner = attachment_db
    attempt, server, channel = uuid4(), uuid4(), uuid4()
    row = await ready(db, owner, attempt, channel=channel, server=server)
    repository = MessageRepository(db)
    await repository.save_message(
        SendMessageCommand(
            server_id=server,
            channel_id=channel,
            author_id=owner,
            client_message_id=attempt,
            attachment_ids=[row["_id"]],
        )
    )
    from app.modules.messages.exceptions import ChannelStreamFencedError, ServerStreamFencedError

    command = SendMessageCommand(
        server_id=server,
        channel_id=channel,
        author_id=owner,
        client_message_id=attempt,
        attachment_ids=[row["_id"]],
    )
    if server_purge:
        await repository.fence_server_stream(server, uuid4())
        with pytest.raises(ServerStreamFencedError):
            await repository.save_message(command)
        while await repository.purge_server_messages_batch(server):
            pass
    else:
        await repository.fence_channel_stream(channel, server, uuid4())
        with pytest.raises(ChannelStreamFencedError):
            await repository.save_message(command)
        while await repository.purge_channel_messages_batch(channel, server):
            pass
    assert await db.messages.count_documents({"channel_id": channel}) == 0
    current = await AttachmentRepository(db).owned(row["_id"], owner)
    assert current["state"] == "cleanup" and current["object_id"] == row["object_id"]
