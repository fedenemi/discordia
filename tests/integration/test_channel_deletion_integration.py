"""Integration tests for channel deletion against an isolated MongoDB replica set."""

import os
from typing import Any
from uuid import uuid4

import pytest
from pymongo.asynchronous.database import AsyncDatabase

from app.modules.messages import (
    ChannelDeletionContractError,
    ChannelStreamFencedError,
    MessageRepository,
    MessageService,
    SendMessageCommand,
)
from app.modules.messages.deletion import ChannelDeletionHandler
from app.modules.messages.schemas import (
    ChannelDeletedEventEnvelope,
    ChannelDeletedNotificationPayload,
)
from tests.integration.test_mongodb import _utc_now_millis

pytest_plugins = ["tests.integration.test_mongodb"]

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        os.getenv("RUN_MONGODB_INTEGRATION_TESTS") != "1",
        reason="set RUN_MONGODB_INTEGRATION_TESTS=1 to use the isolated test database",
    ),
]


async def test_channel_deletion_empty_channel_tombstone_and_outbox(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    """Empty channel receives a tombstone and outbox acknowledgement."""
    client, database = runtime_database
    repository = MessageRepository(database=database, client=client)
    handler = ChannelDeletionHandler(repository)

    server_id = uuid4()
    channel_id = uuid4()
    deletion_event_id = uuid4()
    now = _utc_now_millis()

    envelope = ChannelDeletedEventEnvelope(
        id=deletion_event_id,
        occurred_at=now,
        payload=ChannelDeletedNotificationPayload(
            channel_id=channel_id,
            server_id=server_id,
            channel_name="empty-channel",
            channel_kind="text",
            access_version=1,
            requested_by_user_id=uuid4(),
            requested_at=now,
        ),
    )

    try:
        await handler.handle_channel_deletion(envelope)

        # Verify stream is fenced and purged
        stream = await database.channel_streams.find_one({"_id": channel_id})
        assert stream is not None
        assert stream["server_id"] == server_id
        assert stream["deleted_at"] is not None
        assert stream["deletion_event_id"] == deletion_event_id
        assert stream["history_purged_at"] is not None
        assert stream["purge_event_id"] is not None

        # Verify outbox event exists
        outbox_doc = await database.message_outbox.find_one({"_id": stream["purge_event_id"]})
        assert outbox_doc is not None
        assert outbox_doc["event_type"] == "communications.channel_history_deleted.v1"
        assert outbox_doc["status"] == "pending"
        assert outbox_doc["payload"]["channel_id"] == channel_id
        assert outbox_doc["payload"]["server_id"] == server_id
        assert outbox_doc["payload"]["deletion_event_id"] == deletion_event_id
    finally:
        await database.message_outbox.delete_many({"channel_id": channel_id})
        await database.channel_streams.delete_one({"_id": channel_id})


async def test_channel_deletion_purges_messages_and_preserves_other_channels(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    """Channel with messages has them purged while other channels remain intact."""
    client, database = runtime_database
    service = MessageService(database=database, client=client)
    repository = MessageRepository(database=database, client=client)
    handler = ChannelDeletionHandler(repository)

    server_id = uuid4()
    channel_to_delete = uuid4()
    other_channel = uuid4()
    author_id = uuid4()

    try:
        # Create messages in both channels
        for i in range(5):
            await service.persist_channel_message(
                SendMessageCommand(
                    server_id=server_id,
                    channel_id=channel_to_delete,
                    author_id=author_id,
                    client_message_id=uuid4(),
                    content=f"Delete me {i}",
                )
            )
            await service.persist_channel_message(
                SendMessageCommand(
                    server_id=server_id,
                    channel_id=other_channel,
                    author_id=author_id,
                    client_message_id=uuid4(),
                    content=f"Keep me {i}",
                )
            )

        # Verify initial counts
        count_del = await database.messages.count_documents({"channel_id": channel_to_delete})
        count_keep = await database.messages.count_documents({"channel_id": other_channel})
        assert count_del == 5
        assert count_keep == 5

        # Execute deletion
        deletion_event_id = uuid4()
        now = _utc_now_millis()
        envelope = ChannelDeletedEventEnvelope(
            id=deletion_event_id,
            occurred_at=now,
            payload=ChannelDeletedNotificationPayload(
                channel_id=channel_to_delete,
                server_id=server_id,
                channel_name="chan-del",
                channel_kind="text",
                access_version=1,
                requested_by_user_id=author_id,
                requested_at=now,
            ),
        )
        await handler.handle_channel_deletion(envelope)

        # Deleted channel has 0 messages and 0 message_created outbox events
        assert await database.messages.count_documents({"channel_id": channel_to_delete}) == 0
        assert (
            await database.message_outbox.count_documents(
                {
                    "channel_id": channel_to_delete,
                    "event_type": "communications.message_created.v1",
                }
            )
            == 0
        )

        # Other channel is untouched
        assert await database.messages.count_documents({"channel_id": other_channel}) == 5

        # Further writes to deleted channel are rejected by fence
        with pytest.raises(ChannelStreamFencedError):
            await service.persist_channel_message(
                SendMessageCommand(
                    server_id=server_id,
                    channel_id=channel_to_delete,
                    author_id=author_id,
                    client_message_id=uuid4(),
                    content="Should be fenced",
                )
            )
    finally:
        await database.message_outbox.delete_many(
            {"channel_id": {"$in": [channel_to_delete, other_channel]}}
        )
        await database.messages.delete_many(
            {"channel_id": {"$in": [channel_to_delete, other_channel]}}
        )
        await database.channel_streams.delete_many(
            {"_id": {"$in": [channel_to_delete, other_channel]}}
        )


async def test_channel_deletion_contract_error_on_mismatched_server(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    """Channel associated with another server raises contract error and preserves data."""
    client, database = runtime_database
    service = MessageService(database=database, client=client)
    repository = MessageRepository(database=database, client=client)
    handler = ChannelDeletionHandler(repository)

    server_id = uuid4()
    wrong_server_id = uuid4()
    channel_id = uuid4()
    author_id = uuid4()

    try:
        await service.persist_channel_message(
            SendMessageCommand(
                server_id=server_id,
                channel_id=channel_id,
                author_id=author_id,
                client_message_id=uuid4(),
                content="Protected message",
            )
        )

        envelope = ChannelDeletedEventEnvelope(
            id=uuid4(),
            occurred_at=_utc_now_millis(),
            payload=ChannelDeletedNotificationPayload(
                channel_id=channel_id,
                server_id=wrong_server_id,  # Mismatched!
                channel_name="chan",
                channel_kind="text",
                access_version=1,
                requested_by_user_id=author_id,
                requested_at=_utc_now_millis(),
            ),
        )

        with pytest.raises(ChannelDeletionContractError):
            await handler.handle_channel_deletion(envelope)

        # Message must still exist
        assert await database.messages.count_documents({"channel_id": channel_id}) == 1
    finally:
        await database.message_outbox.delete_many({"channel_id": channel_id})
        await database.messages.delete_many({"channel_id": channel_id})
        await database.channel_streams.delete_one({"_id": channel_id})


async def test_channel_deletion_duplicate_and_reconstruction(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    """Duplicate requests preserve purge_event_id, and reconstruct outbox if missing."""
    client, database = runtime_database
    repository = MessageRepository(database=database, client=client)
    handler = ChannelDeletionHandler(repository)

    server_id = uuid4()
    channel_id = uuid4()
    deletion_event_id = uuid4()
    now = _utc_now_millis()

    envelope = ChannelDeletedEventEnvelope(
        id=deletion_event_id,
        occurred_at=now,
        payload=ChannelDeletedNotificationPayload(
            channel_id=channel_id,
            server_id=server_id,
            channel_name="chan",
            channel_kind="text",
            access_version=1,
            requested_by_user_id=uuid4(),
            requested_at=now,
        ),
    )

    try:
        # 1. First execution
        await handler.handle_channel_deletion(envelope)
        stream = await database.channel_streams.find_one({"_id": channel_id})
        assert stream is not None
        original_purge_event_id = stream["purge_event_id"]

        # 2. Duplicate execution -> preserves purge_event_id
        await handler.handle_channel_deletion(envelope)
        stream_dup = await database.channel_streams.find_one({"_id": channel_id})
        assert stream_dup is not None
        assert stream_dup["purge_event_id"] == original_purge_event_id

        # 3. Simulate TTL expiration by deleting the outbox document
        await database.message_outbox.delete_one({"_id": original_purge_event_id})
        assert await database.message_outbox.find_one({"_id": original_purge_event_id}) is None

        # 4. Third execution -> reconstructs outbox document with original purge_event_id
        await handler.handle_channel_deletion(envelope)
        reconstructed = await database.message_outbox.find_one({"_id": original_purge_event_id})
        assert reconstructed is not None
        assert reconstructed["_id"] == original_purge_event_id
        assert reconstructed["status"] == "pending"
        assert reconstructed["payload"]["deletion_event_id"] == deletion_event_id
    finally:
        await database.message_outbox.delete_many({"channel_id": channel_id})
        await database.channel_streams.delete_one({"_id": channel_id})
