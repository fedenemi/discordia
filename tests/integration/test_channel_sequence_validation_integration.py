"""Replica-set endpoint coverage for durable sequence decisions and deletion."""

import os
from typing import Any
from uuid import uuid4

import httpx
import pytest
from bson.int64 import Int64
from pymongo.asynchronous.database import AsyncDatabase

from app.core.config import InternalServiceIngressSettings, Settings
from app.core.factory import create_app
from app.modules.messages.deletion import ChannelDeletionHandler
from app.modules.messages.deps import get_message_service
from app.modules.messages.repository import MessageRepository
from app.modules.messages.schemas import SendMessageCommand
from app.modules.messages.service import MessageService
from tests.integration.test_mongodb import _message_document, _stream_document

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
ENDPOINT = "/internal/v1/channel-sequence-validations"


async def test_committed_sequence_endpoint_tracks_snapshot_and_channel_deletion(
    runtime_database: tuple[Any, AsyncDatabase[dict[str, Any]]],
    runtime_settings,
) -> None:
    client, database = runtime_database
    service = MessageService(database=database, client=client)
    server_id = uuid4()
    channel_id = uuid4()
    other_server_id = uuid4()
    other_channel_id = uuid4()
    missing_message_channel_id = uuid4()
    fenced_channel_id = uuid4()
    author_id = uuid4()
    channel_ids = {
        channel_id,
        other_channel_id,
        missing_message_channel_id,
        fenced_channel_id,
    }

    async def provide_service() -> MessageService:
        return service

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
    app.dependency_overrides[get_message_service] = provide_service
    repository = MessageRepository(database=database, client=client)

    try:
        await service.persist_channel_message(
            SendMessageCommand(
                server_id=server_id,
                channel_id=channel_id,
                author_id=author_id,
                client_message_id=uuid4(),
                content="committed content must stay private",
            )
        )
        wrong_scope_stream = _stream_document(
            channel_id=other_channel_id,
            server_id=other_server_id,
        )
        wrong_scope_message = _message_document(
            server_id=other_server_id,
            channel_id=other_channel_id,
            sequence=Int64(1),
        )
        await database.channel_streams.insert_one(wrong_scope_stream)
        await database.messages.insert_one(wrong_scope_message)

        await database.channel_streams.insert_one(
            _stream_document(channel_id=missing_message_channel_id, server_id=server_id)
        )
        await database.channel_streams.update_one(
            {"_id": missing_message_channel_id},
            {"$set": {"last_sequence": Int64(7)}},
        )

        await service.persist_channel_message(
            SendMessageCommand(
                server_id=server_id,
                channel_id=fenced_channel_id,
                author_id=author_id,
                client_message_id=uuid4(),
                content="message fenced before purge",
            )
        )

        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://communications.integration",
            headers={AUTH_HEADER: AUTH_CREDENTIAL},
        ) as http:

            async def validate(
                requested_server: Any,
                requested_channel: Any,
                sequence: str,
            ) -> httpx.Response:
                return await http.post(
                    ENDPOINT,
                    json={
                        "server_id": str(requested_server),
                        "channel_id": str(requested_channel),
                        "sequence": sequence,
                    },
                )

            committed = await validate(server_id, channel_id, "1")
            assert committed.status_code == 200
            assert committed.json() == {
                "committed": True,
                "server_id": str(server_id),
                "channel_id": str(channel_id),
                "sequence": "1",
            }
            assert "content" not in committed.json()

            assert (await validate(server_id, channel_id, "2")).status_code == 409
            assert (await validate(other_server_id, channel_id, "1")).status_code == 409
            assert (await validate(server_id, other_channel_id, "1")).status_code == 409
            assert (await validate(server_id, uuid4(), "1")).status_code == 409
            assert (await validate(server_id, missing_message_channel_id, "7")).status_code == 409

            await repository.fence_channel_stream(
                channel_id=fenced_channel_id,
                server_id=server_id,
                deletion_event_id=uuid4(),
            )
            assert await database.messages.count_documents({"channel_id": fenced_channel_id}) == 1
            assert (await validate(server_id, fenced_channel_id, "1")).status_code == 409

            await ChannelDeletionHandler(repository).execute_purge(
                channel_id=channel_id,
                server_id=server_id,
                deletion_event_id=uuid4(),
            )
            assert await database.messages.count_documents({"channel_id": channel_id}) == 0
            assert (await validate(server_id, channel_id, "1")).status_code == 409
    finally:
        await database.message_outbox.delete_many({"channel_id": {"$in": list(channel_ids)}})
        await database.messages.delete_many({"channel_id": {"$in": list(channel_ids)}})
        await database.channel_streams.delete_many({"_id": {"$in": list(channel_ids)}})
