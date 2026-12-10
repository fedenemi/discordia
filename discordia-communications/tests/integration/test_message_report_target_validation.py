"""Real MongoDB coverage for moderation-report message target decisions."""

import asyncio
import os
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

import httpx
import pytest
from pymongo.asynchronous.database import AsyncDatabase

from app.core.config import InternalServiceIngressSettings, Settings
from app.core.factory import create_app
from app.modules.messages.deps import get_message_service
from app.modules.messages.direct_repository import DirectRepository
from app.modules.messages.direct_schemas import DirectSend
from app.modules.messages.repository import MessageRepository
from app.modules.messages.schemas import SendMessageCommand
from app.modules.messages.service import MessageService

pytest_plugins = ["tests.integration.test_mongodb"]

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        os.getenv("RUN_MONGODB_INTEGRATION_TESTS") != "1",
        reason="set RUN_MONGODB_INTEGRATION_TESTS=1 to use the isolated test database",
    ),
]

AUTH_HEADER = "X-Service-Authorization"
AUTH_CREDENTIAL = "integration-only-communications-credential"
ENDPOINT = "/internal/v1/message-report-target-decisions"


def _app(runtime_settings, service: MessageService):
    app = create_app(
        Settings(
            _env_file=None,
            mongodb=runtime_settings,
            internal_service=InternalServiceIngressSettings(
                auth_header=AUTH_HEADER,
                credential=AUTH_CREDENTIAL,
            ),
        )
    )

    async def provide_service() -> MessageService:
        return service

    app.dependency_overrides[get_message_service] = provide_service
    return app


async def _decision(http: httpx.AsyncClient, server_id, channel_id, message_id):
    return await http.post(
        ENDPOINT,
        json={
            "server_id": str(server_id),
            "channel_id": str(channel_id),
            "message_id": str(message_id),
        },
    )


async def test_endpoint_accepts_only_active_exact_server_messages(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
    migration_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
    runtime_settings,
    caplog,
) -> None:
    client, database = runtime_database
    migration_client, migration = migration_database
    repository = MessageRepository(database, client)
    service = MessageService(repository=repository)
    author_id = uuid4()
    server_id, channel_id = uuid4(), uuid4()
    fenced_channel_id, fenced_server_id = uuid4(), uuid4()
    server_fenced_channel_id = uuid4()
    other_user_id = uuid4()
    direct_store = DirectRepository(migration, migration_client)
    direct_message = None
    message_ids = []
    channel_ids = {channel_id, fenced_channel_id, server_fenced_channel_id}
    server_ids = {server_id, fenced_server_id}

    async def create_message(target_server, target_channel, content):
        message = await service.persist_channel_message(
            SendMessageCommand(
                server_id=target_server,
                channel_id=target_channel,
                author_id=author_id,
                client_message_id=uuid4(),
                content=content,
            )
        )
        message_ids.append(message.id)
        return message

    try:
        active = await create_message(server_id, channel_id, "private report target content")
        channel_fenced = await create_message(
            server_id, fenced_channel_id, "channel deletion race content"
        )
        server_fenced = await create_message(
            fenced_server_id, server_fenced_channel_id, "server deletion race content"
        )
        direct_message = await direct_store.send(
            author_id,
            DirectSend(
                type="dm.send.v1",
                recipient_id=other_user_id,
                client_message_id=uuid4(),
                content="private direct content",
            ),
        )
        stored_before = await database.messages.find_one({"_id": active.id})

        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=_app(runtime_settings, service)),
            base_url="http://communications.integration",
            headers={AUTH_HEADER: AUTH_CREDENTIAL},
        ) as http:
            accepted = await _decision(http, server_id, channel_id, active.id)
            assert accepted.status_code == 200
            assert accepted.json() == {
                "server_id": str(server_id),
                "channel_id": str(channel_id),
                "message_id": str(active.id),
                "author_user_id": str(author_id),
                "message_created_at": stored_before["created_at"]
                .isoformat()
                .replace("+00:00", "Z"),
            }
            assert await database.messages.find_one({"_id": active.id}) == stored_before

            for requested_server, requested_channel, requested_message in (
                (uuid4(), channel_id, active.id),
                (server_id, uuid4(), active.id),
                (server_id, channel_id, uuid4()),
                (server_id, channel_id, direct_message.id),
            ):
                denied = await _decision(
                    http, requested_server, requested_channel, requested_message
                )
                assert denied.status_code == 404

            await migration.messages.update_one(
                {"_id": active.id},
                {
                    "$set": {"content": None, "deleted_at": datetime.now(UTC)},
                    "$inc": {"revision": 1},
                },
            )
            assert (await _decision(http, server_id, channel_id, active.id)).status_code == 404

            await migration.channel_streams.update_one(
                {"_id": fenced_channel_id},
                {"$set": {"deleted_at": datetime.now(UTC), "deletion_event_id": uuid4()}},
            )
            assert await database.messages.find_one({"_id": channel_fenced.id}) is not None
            assert (
                await _decision(http, server_id, fenced_channel_id, channel_fenced.id)
            ).status_code == 404

            await migration.server_streams.update_one(
                {"_id": fenced_server_id},
                {"$set": {"deleted_at": datetime.now(UTC), "deletion_event_id": uuid4()}},
            )
            assert await database.messages.find_one({"_id": server_fenced.id}) is not None
            assert (
                await _decision(http, fenced_server_id, server_fenced_channel_id, server_fenced.id)
            ).status_code == 404

        logged = caplog.text
        assert "private report target content" not in logged
        assert "private direct content" not in logged
        assert AUTH_CREDENTIAL not in logged
    finally:
        if direct_message is not None:
            # A pending push event would otherwise be leased by later outbox tests.
            await migration.message_outbox.delete_many({"payload.message_id": direct_message.id})
            await migration.direct_messages.delete_one({"_id": direct_message.id})
            await migration.direct_conversations.delete_one({"_id": direct_message.conversation_id})
        await migration.message_reactions.delete_many({"message_id": {"$in": message_ids}})
        await migration.message_outbox.delete_many({"channel_id": {"$in": list(channel_ids)}})
        await migration.messages.delete_many({"_id": {"$in": message_ids}})
        await migration.channel_streams.delete_many({"_id": {"$in": list(channel_ids)}})
        await migration.server_streams.delete_many({"_id": {"$in": list(server_ids)}})


async def test_deletion_race_returns_one_consistent_snapshot_then_observes_tombstone(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
    migration_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
    runtime_settings,
) -> None:
    client, database = runtime_database
    _, migration = migration_database
    repository = MessageRepository(database, client)
    service = MessageService(repository=repository)
    server_id, channel_id, author_id = uuid4(), uuid4(), uuid4()
    message = await service.persist_channel_message(
        SendMessageCommand(
            server_id=server_id,
            channel_id=channel_id,
            author_id=author_id,
            client_message_id=uuid4(),
            content="content hidden during the snapshot race",
        )
    )
    stream_read = asyncio.Event()
    resume_read = asyncio.Event()

    class PausedStreams:
        def __init__(self) -> None:
            self.collection = database.channel_streams
            self.paused = False

        async def find_one(self, *args: Any, **kwargs: Any) -> Any:
            result = await self.collection.find_one(*args, **kwargs)
            if kwargs.get("session") is not None and not self.paused:
                self.paused = True
                stream_read.set()
                await resume_read.wait()
            return result

        def __getattr__(self, name: str) -> Any:
            return getattr(self.collection, name)

    class PausedDatabase:
        channel_streams = PausedStreams()

        def __getattr__(self, name: str) -> Any:
            return getattr(database, name)

    paused_service = MessageService(repository=MessageRepository(PausedDatabase(), client))
    request_task = None
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=_app(runtime_settings, paused_service)),
            base_url="http://communications.integration",
            headers={AUTH_HEADER: AUTH_CREDENTIAL},
        ) as http:
            request_task = asyncio.create_task(_decision(http, server_id, channel_id, message.id))
            await asyncio.wait_for(stream_read.wait(), timeout=5)
            await migration.messages.update_one(
                {"_id": message.id},
                {
                    "$set": {"content": None, "deleted_at": datetime.now(UTC)},
                    "$inc": {"revision": 1},
                },
            )
            resume_read.set()
            raced = await asyncio.wait_for(request_task, timeout=5)
            assert raced.status_code == 200

            current = await _decision(http, server_id, channel_id, message.id)
            assert current.status_code == 404
    finally:
        resume_read.set()
        if request_task is not None and not request_task.done():
            request_task.cancel()
            await asyncio.gather(request_task, return_exceptions=True)
        await migration.message_reactions.delete_many({"message_id": message.id})
        await migration.message_outbox.delete_many({"channel_id": channel_id})
        await migration.messages.delete_one({"_id": message.id})
        await migration.channel_streams.delete_one({"_id": channel_id})
        await migration.server_streams.delete_one({"_id": server_id})
