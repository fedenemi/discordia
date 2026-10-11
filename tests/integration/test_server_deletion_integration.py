"""Integration coverage for durable server deletion and restart recovery."""

import asyncio
import os
from typing import Any
from uuid import UUID, uuid4

import pytest
from pymongo.asynchronous.database import AsyncDatabase

from app.modules.messages import (
    MessageRepository,
    MessageService,
    SendMessageCommand,
    SequenceAllocationError,
    ServerDeletedEventEnvelope,
    ServerDeletedNotificationPayload,
    ServerDeletionContractError,
    ServerStreamFencedError,
)
from app.modules.messages.deletion import ServerDeletionHandler
from tests.integration.test_mongodb import _utc_now_millis

pytest_plugins = ["tests.integration.test_mongodb"]

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        os.getenv("RUN_MONGODB_INTEGRATION_TESTS") != "1",
        reason="set RUN_MONGODB_INTEGRATION_TESTS=1 to use the isolated test database",
    ),
]


def _deletion_event(server_id: UUID, event_id: UUID | None = None) -> ServerDeletedEventEnvelope:
    now = _utc_now_millis()
    return ServerDeletedEventEnvelope(
        id=event_id or uuid4(),
        occurred_at=now,
        payload=ServerDeletedNotificationPayload(
            server_id=server_id,
            access_version=1,
            requested_by_user_id=uuid4(),
            requested_at=now,
        ),
    )


async def _send_messages(
    service: MessageService,
    server_id: UUID,
    channel_id: UUID,
    count: int,
) -> None:
    author_id = uuid4()
    for index in range(count):
        await service.persist_channel_message(
            SendMessageCommand(
                server_id=server_id,
                channel_id=channel_id,
                author_id=author_id,
                client_message_id=uuid4(),
                content=f"message {index}",
            )
        )


async def _cleanup_server(database: AsyncDatabase[dict[str, Any]], server_id: UUID) -> None:
    await database.message_outbox.delete_many({"server_id": server_id})
    await database.messages.delete_many({"server_id": server_id})
    await database.channel_streams.delete_many({"server_id": server_id})
    await database.server_streams.delete_one({"_id": server_id})


async def test_server_deletion_purges_owned_data_and_preserves_another_server(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    """The terminal purge removes one server without widening its ownership scope."""
    client, database = runtime_database
    service = MessageService(database=database, client=client)
    repository = MessageRepository(database=database, client=client)
    handler = ServerDeletionHandler(repository)
    deleted_server, active_server = uuid4(), uuid4()
    deleted_channel, active_channel = uuid4(), uuid4()
    envelope = _deletion_event(deleted_server)

    try:
        await _send_messages(service, deleted_server, deleted_channel, 4)
        await _send_messages(service, active_server, active_channel, 3)

        await handler.handle_server_deletion(envelope)

        assert await database.messages.count_documents({"server_id": deleted_server}) == 0
        assert await database.channel_streams.count_documents({"server_id": deleted_server}) == 0
        assert (
            await database.message_outbox.count_documents(
                {
                    "server_id": deleted_server,
                    "event_type": {"$ne": "communications.server_history_deleted.v1"},
                }
            )
            == 0
        )
        stream = await database.server_streams.find_one({"_id": deleted_server})
        assert stream is not None
        assert stream["deletion_event_id"] == envelope.id
        assert stream["history_purged_at"] is not None
        acknowledgement = await database.message_outbox.find_one({"_id": stream["purge_event_id"]})
        assert acknowledgement is not None
        assert acknowledgement["event_type"] == "communications.server_history_deleted.v1"
        assert acknowledgement["payload"]["deletion_event_id"] == envelope.id

        assert await database.messages.count_documents({"server_id": active_server}) == 3
        assert await database.channel_streams.count_documents({"server_id": active_server}) == 1
        with pytest.raises(ServerStreamFencedError):
            await _send_messages(service, deleted_server, deleted_channel, 1)
    finally:
        await _cleanup_server(database, deleted_server)
        await _cleanup_server(database, active_server)


async def test_server_deletion_replays_after_restart_and_rejects_another_event(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    """A replay preserves its receipt identity even after the outbox row expires."""
    client, database = runtime_database
    server_id, channel_id = uuid4(), uuid4()
    envelope = _deletion_event(server_id)
    service = MessageService(database=database, client=client)

    try:
        await _send_messages(service, server_id, channel_id, 2)
        first_handler = ServerDeletionHandler(MessageRepository(database, client))
        await first_handler.handle_server_deletion(envelope)
        stream = await database.server_streams.find_one({"_id": server_id})
        assert stream is not None
        purge_event_id = stream["purge_event_id"]
        await database.message_outbox.delete_one({"_id": purge_event_id})

        restarted_handler = ServerDeletionHandler(MessageRepository(database, client))
        await restarted_handler.handle_server_deletion(envelope)

        replayed = await database.message_outbox.find_one({"_id": purge_event_id})
        assert replayed is not None
        assert replayed["status"] == "pending"
        with pytest.raises(ServerDeletionContractError):
            await restarted_handler.handle_server_deletion(_deletion_event(server_id))
    finally:
        await _cleanup_server(database, server_id)


async def test_server_deletion_resumes_from_a_persisted_partial_purge(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    """A new worker finishes bounded cleanup after the first worker stops mid-flight."""
    client, database = runtime_database
    server_id, channel_id = uuid4(), uuid4()
    envelope = _deletion_event(server_id)

    try:
        service = MessageService(database=database, client=client)
        await _send_messages(service, server_id, channel_id, 4)
        first_repository = MessageRepository(database, client)
        await first_repository.fence_server_stream(server_id, envelope.id)
        assert await first_repository.purge_server_messages_batch(server_id, 1) == 1

        restarted_handler = ServerDeletionHandler(MessageRepository(database, client))
        await restarted_handler.handle_server_deletion(envelope)

        assert await database.messages.count_documents({"server_id": server_id}) == 0
        assert await database.channel_streams.count_documents({"server_id": server_id}) == 0
        stream = await database.server_streams.find_one({"_id": server_id})
        assert stream is not None and stream["history_purged_at"] is not None
    finally:
        await _cleanup_server(database, server_id)


async def test_server_fence_serializes_with_concurrent_message_writes(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    """No transaction can leave server-owned messages committed after purge completion."""
    client, database = runtime_database
    server_id, channel_id = uuid4(), uuid4()
    service = MessageService(database=database, client=client)
    handler = ServerDeletionHandler(MessageRepository(database, client))
    envelope = _deletion_event(server_id)

    try:
        writes = [
            asyncio.create_task(_send_messages(service, server_id, channel_id, 1))
            for _ in range(12)
        ]
        results = await asyncio.gather(
            handler.handle_server_deletion(envelope), *writes, return_exceptions=True
        )

        assert results[0] is None
        assert all(
            result is None or isinstance(result, (ServerStreamFencedError, SequenceAllocationError))
            for result in results[1:]
        )
        assert await database.messages.count_documents({"server_id": server_id}) == 0
        assert await database.channel_streams.count_documents({"server_id": server_id}) == 0
        with pytest.raises(ServerStreamFencedError):
            await _send_messages(service, server_id, channel_id, 1)
    finally:
        await _cleanup_server(database, server_id)
