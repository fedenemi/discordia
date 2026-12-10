"""Live MongoDB checks for redaction, recovery, and the channel-deletion race."""

import asyncio
import json
import os
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from pymongo.asynchronous.database import AsyncDatabase
from pymongo.errors import OperationFailure

from app.integrations.rabbitmq import MemoryEventPublisher
from app.modules.messages.exceptions import ChannelStreamFencedError, ServerStreamFencedError
from app.modules.messages.outbox import OutboxProcessor
from app.modules.messages.repository import MessageRepository
from app.modules.messages.schemas import DeleteMessageCommand, SendMessageCommand
from app.modules.messages.service import MessageService

pytest_plugins = ["tests.integration.test_mongodb"]

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        os.getenv("RUN_MONGODB_INTEGRATION_TESTS") != "1",
        reason="set RUN_MONGODB_INTEGRATION_TESTS=1 to use the isolated test database",
    ),
]


AUDIT_EVENT = "communications.message_deleted_by_moderator.v1"


def _verifier(*, can_manage: bool = False) -> SimpleNamespace:
    return SimpleNamespace(
        can_view_channel=AsyncMock(return_value=True),
        can_manage_messages=AsyncMock(return_value=can_manage),
    )


async def _send(service: MessageService, server_id, channel_id, author_id, content: str):
    return await service.persist_channel_message(
        SendMessageCommand(
            server_id=server_id,
            channel_id=channel_id,
            author_id=author_id,
            client_message_id=uuid4(),
            content=content,
        )
    )


async def _clean(database: AsyncDatabase[dict[str, Any]], channel_id, server_id) -> None:
    await database.message_outbox.delete_many({"channel_id": channel_id})
    await database.messages.delete_many({"channel_id": channel_id})
    await database.channel_streams.delete_one({"_id": channel_id})
    await database.server_streams.delete_one({"_id": server_id})


async def test_delete_is_idempotent_and_history_never_returns_text(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    client, database = runtime_database
    service = MessageService(database=database, client=client)
    server_id, channel_id, author_id = (uuid4() for _ in range(3))
    try:
        anchor = await _send(service, server_id, channel_id, author_id, "Earlier")
        target = await _send(service, server_id, channel_id, author_id, "Remove this")
        later = await _send(service, server_id, channel_id, author_id, "Later")
        stored_before = await database.messages.find_one({"_id": target.id})
        stream_before = await database.channel_streams.find_one({"_id": channel_id})
        command = DeleteMessageCommand(
            channel_id=channel_id, message_id=target.id, requester_id=author_id
        )

        first = await service.delete_message(command, _verifier())
        second = await service.delete_message(command, _verifier())

        assert first == second
        assert first.content is None and first.deleted_at is not None
        assert first.revision == 1 and first.sequence == target.sequence
        assert (first.id, first.author_id, first.created_at) == (
            target.id,
            target.author_id,
            stored_before["created_at"],
        )
        history = await service.get_channel_history(channel_id)
        assert [message.id for message in history.items] == [anchor.id, later.id]
        replay = await service.get_channel_messages_after(channel_id, after=anchor.sequence)
        assert [message.id for message in replay] == [target.id, later.id]
        assert replay[0].content is None
        stream_after = await database.channel_streams.find_one({"_id": channel_id})
        assert stream_after["last_sequence"] == stream_before["last_sequence"]
        assert stream_after["last_message_at"] == stream_before["last_message_at"]
        assert await database.message_outbox.count_documents({"channel_id": channel_id}) == 3
        stored = await database.messages.find_one({"_id": target.id})
        assert "deleted_by_user_id" not in stored
        assert "moderation_event_id" not in stored
        assert await database.message_outbox.count_documents({"event_type": AUDIT_EVENT}) == 0
    finally:
        await _clean(database, channel_id, server_id)


async def test_moderator_delete_preserves_one_original_content_free_audit_fact(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    client, database = runtime_database
    service = MessageService(database=database, client=client)
    server_id, channel_id, author_id, first_moderator, second_moderator = (
        uuid4() for _ in range(5)
    )
    try:
        target = await _send(service, server_id, channel_id, author_id, "Sensitive text")
        first = await service.delete_message(
            DeleteMessageCommand(
                channel_id=channel_id,
                message_id=target.id,
                requester_id=first_moderator,
            ),
            _verifier(can_manage=True),
        )
        await service.delete_message(
            DeleteMessageCommand(
                channel_id=channel_id,
                message_id=target.id,
                requester_id=second_moderator,
            ),
            _verifier(can_manage=True),
        )

        stored = await database.messages.find_one({"_id": target.id})
        events = await database.message_outbox.find({"event_type": AUDIT_EVENT}).to_list()
        assert first.deleted_at == stored["deleted_at"]
        assert stored["deleted_by_user_id"] == first_moderator
        assert stored["moderation_event_id"] == events[0]["_id"]
        assert len(events) == 1
        assert events[0]["created_at"] == stored["deleted_at"]
        assert events[0]["payload"] == {
            "server_id": server_id,
            "channel_id": channel_id,
            "message_id": target.id,
            "actor_user_id": first_moderator,
            "target_user_id": author_id,
            "deleted_at": stored["deleted_at"],
        }
        assert "content" not in events[0]["payload"]
    finally:
        await _clean(database, channel_id, server_id)


async def test_concurrent_moderator_deletes_create_one_audit_event(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    client, database = runtime_database
    service = MessageService(database=database, client=client)
    server_id, channel_id, author_id, moderator_id = (uuid4() for _ in range(4))
    try:
        target = await _send(service, server_id, channel_id, author_id, "Concurrent target")
        command = DeleteMessageCommand(
            channel_id=channel_id,
            message_id=target.id,
            requester_id=moderator_id,
        )

        results = await asyncio.gather(
            service.delete_message(command, _verifier(can_manage=True)),
            service.delete_message(command, _verifier(can_manage=True)),
        )

        assert results[0] == results[1]
        assert await database.message_outbox.count_documents({"event_type": AUDIT_EVENT}) == 1
        stored = await database.messages.find_one({"_id": target.id})
        assert stored["moderation_event_id"] is not None
    finally:
        await _clean(database, channel_id, server_id)


async def test_invalid_audit_outbox_rolls_back_the_tombstone(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    client, database = runtime_database
    server_id, channel_id, author_id, moderator_id = (uuid4() for _ in range(4))
    initial = MessageService(database=database, client=client)

    class InvalidAuditRepository(MessageRepository):
        @staticmethod
        def _build_moderator_deletion_outbox_document(**kwargs):
            document = MessageRepository._build_moderator_deletion_outbox_document(**kwargs)
            document["payload"]["content"] = "must be rejected"
            return document

    try:
        target = await _send(initial, server_id, channel_id, author_id, "Rollback target")
        service = MessageService(repository=InvalidAuditRepository(database, client))
        with pytest.raises(OperationFailure) as captured:
            await service.delete_message(
                DeleteMessageCommand(
                    channel_id=channel_id,
                    message_id=target.id,
                    requester_id=moderator_id,
                ),
                _verifier(can_manage=True),
            )

        assert captured.value.code == 121
        stored = await database.messages.find_one({"_id": target.id})
        assert stored["content"] == "Rollback target"
        assert stored.get("deleted_at") is None
        assert await database.message_outbox.count_documents({"event_type": AUDIT_EVENT}) == 0
    finally:
        await _clean(database, channel_id, server_id)


async def test_pending_audit_survives_failure_and_a_new_processor_publishes_it(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    client, database = runtime_database
    service = MessageService(database=database, client=client)
    server_id, channel_id, author_id, moderator_id = (uuid4() for _ in range(4))
    try:
        target = await _send(service, server_id, channel_id, author_id, "Retry target")
        await database.message_outbox.delete_many(
            {"channel_id": channel_id, "event_type": "communications.message_created.v1"}
        )
        await service.delete_message(
            DeleteMessageCommand(
                channel_id=channel_id,
                message_id=target.id,
                requester_id=moderator_id,
            ),
            _verifier(can_manage=True),
        )
        event = await database.message_outbox.find_one({"event_type": AUDIT_EVENT})
        failing = AsyncMock()
        failing.publish.side_effect = RuntimeError("broker unavailable")
        assert await OutboxProcessor(database, failing, max_attempts=1).process_one()
        pending = await database.message_outbox.find_one({"_id": event["_id"]})
        assert pending["status"] == "pending"

        await database.message_outbox.update_one(
            {"_id": event["_id"]}, {"$set": {"available_at": datetime.now(UTC)}}
        )
        publisher = MemoryEventPublisher()
        assert await OutboxProcessor(database, publisher).process_one()
        assert len(publisher.published_events) == 1
        _, route, body = publisher.published_events[0]
        published = json.loads(body)
        assert route == AUDIT_EVENT
        assert published["id"] == str(event["_id"])
        assert "content" not in published["payload"]
        stored = await database.message_outbox.find_one({"_id": event["_id"]})
        assert stored["status"] == "published"
    finally:
        await _clean(database, channel_id, server_id)


async def test_delete_stream_write_serializes_with_channel_fence(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
    monkeypatch,
) -> None:
    client, database = runtime_database
    server_id, channel_id, author_id = (uuid4() for _ in range(3))
    initial = MessageService(database=database, client=client)
    guard_written = asyncio.Event()
    release_delete = asyncio.Event()

    from app.modules.messages.stream_guard import guard_channel_stream

    async def paused_guard(database, session, guarded_channel_id):
        result = await guard_channel_stream(database, session, guarded_channel_id)
        guard_written.set()
        await release_delete.wait()
        return result

    monkeypatch.setattr("app.modules.messages.repository.guard_channel_stream", paused_guard)

    try:
        moderator_id = uuid4()
        target = await _send(initial, server_id, channel_id, author_id, "Race target")
        command = DeleteMessageCommand(
            channel_id=channel_id, message_id=target.id, requester_id=moderator_id
        )
        service = MessageService(repository=MessageRepository(database, client))
        delete_task = asyncio.create_task(
            service.delete_message(command, _verifier(can_manage=True))
        )
        await asyncio.wait_for(guard_written.wait(), timeout=5)
        fence_task = asyncio.create_task(
            MessageRepository(database, client).fence_channel_stream(channel_id, server_id, uuid4())
        )
        await asyncio.sleep(0.1)
        assert not fence_task.done(), "The fence overtook an uncommitted delete guard"
        release_delete.set()
        deleted, fenced = await asyncio.wait_for(
            asyncio.gather(delete_task, fence_task), timeout=10
        )
        assert deleted.content is None and deleted.revision == 1
        assert fenced["deleted_at"] is not None
        assert await database.message_outbox.count_documents({"event_type": AUDIT_EVENT}) == 1
        with pytest.raises(ChannelStreamFencedError):
            await initial.delete_message(command, _verifier(can_manage=True))
    finally:
        release_delete.set()
        await _clean(database, channel_id, server_id)


async def test_server_fence_serializes_with_audited_delete_and_terminal_purge_removes_event(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
) -> None:
    client, database = runtime_database
    server_id, channel_id, author_id, moderator_id = (uuid4() for _ in range(4))
    initial = MessageService(database=database, client=client)
    guard_written = asyncio.Event()
    release_delete = asyncio.Event()

    class PausedServerGuardRepository(MessageRepository):
        async def _touch_server_stream(self, session, guarded_server_id, now):
            result = await super()._touch_server_stream(session, guarded_server_id, now)
            guard_written.set()
            await release_delete.wait()
            return result

    try:
        target = await _send(initial, server_id, channel_id, author_id, "Server race")
        command = DeleteMessageCommand(
            channel_id=channel_id,
            message_id=target.id,
            requester_id=moderator_id,
        )
        service = MessageService(repository=PausedServerGuardRepository(database, client))
        delete_task = asyncio.create_task(
            service.delete_message(command, _verifier(can_manage=True))
        )
        await asyncio.wait_for(guard_written.wait(), timeout=5)
        repository = MessageRepository(database, client)
        fence_task = asyncio.create_task(repository.fence_server_stream(server_id, uuid4()))
        await asyncio.sleep(0.1)
        assert not fence_task.done()
        release_delete.set()
        await asyncio.wait_for(asyncio.gather(delete_task, fence_task), timeout=10)
        assert await database.message_outbox.count_documents({"event_type": AUDIT_EVENT}) == 1

        with pytest.raises(ServerStreamFencedError):
            await initial.delete_message(command, _verifier(can_manage=True))
        assert await repository.purge_server_outbox_batch(server_id) >= 1
        assert await database.message_outbox.count_documents({"event_type": AUDIT_EVENT}) == 0
    finally:
        release_delete.set()
        await _clean(database, channel_id, server_id)
