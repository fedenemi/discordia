"""Checks for the DIS-226 server deletion contract and lifecycle."""

import json
from datetime import UTC, datetime
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, call
from uuid import UUID, uuid4

import pytest
from pydantic import ValidationError

from app.core.config import RabbitMQSettings
from app.integrations.rabbitmq import RabbitMQEventConsumer, RabbitMQRevocationConsumer
from app.modules.messages.deletion import ServerDeletionHandler
from app.modules.messages.exceptions import ServerDeletionContractError
from app.modules.messages.outbox import serialize_outbox_event
from app.modules.messages.schemas import ServerDeletedEventEnvelope
from app.modules.realtime.adapter import MemoryFanoutAdapter
from app.modules.realtime.manager import ConnectionManager, ServerDeletedError

FIXTURE = Path(__file__).parent / "fixtures/server-deletion-v1/server-deleted.json"


def test_server_deleted_contract_fixture() -> None:
    """Keep the Communications consumer aligned with the DIS-225 v1 fixture."""
    envelope = ServerDeletedEventEnvelope.model_validate_json(FIXTURE.read_bytes())

    assert envelope.type == "servers.server_deleted.v1"
    assert envelope.payload.access_version == 9
    assert envelope.payload.requested_at.isoformat() == "2026-10-08T17:59:59+00:00"


@pytest.mark.parametrize(
    "mutate",
    [
        lambda body: body.update(type="servers.server_deleted.v2"),
        lambda body: body["payload"].update(access_version=0),
        lambda body: body["payload"].update(requested_at="2026-10-08T17:59:59"),
    ],
)
def test_server_deleted_contract_rejects_incompatible_input(mutate) -> None:
    """Reject another version, a nonpositive fence, and timezone-free input."""
    body = json.loads(FIXTURE.read_text())
    mutate(body)

    with pytest.raises(ValidationError):
        ServerDeletedEventEnvelope.model_validate(body)


async def test_server_deletion_handler_resumes_every_bounded_purge() -> None:
    """Fence first, drain each owned collection, then stage the receipt."""
    repository = AsyncMock()
    repository.purge_server_messages_batch.side_effect = [500, 1, 0]
    repository.purge_server_outbox_batch.side_effect = [2, 0]
    repository.purge_server_channel_streams_batch.side_effect = [3, 0]
    envelope = ServerDeletedEventEnvelope.model_validate_json(FIXTURE.read_bytes())

    await ServerDeletionHandler(repository).handle_server_deletion(envelope)

    repository.fence_server_stream.assert_awaited_once_with(envelope.payload.server_id, envelope.id)
    assert repository.purge_server_messages_batch.await_count == 3
    assert repository.purge_server_outbox_batch.await_count == 2
    assert repository.purge_server_channel_streams_batch.await_count == 2
    repository.finalize_server_purge.assert_awaited_once()


def test_serialize_server_history_deleted_acknowledgement() -> None:
    """Publish the stable source event ID without inventing a channel scope."""
    event_id, server_id, deletion_event_id = (uuid4() for _ in range(3))
    now = datetime.now(UTC)
    body = serialize_outbox_event(
        {
            "_id": event_id,
            "server_id": server_id,
            "event_type": "communications.server_history_deleted.v1",
            "payload": {
                "server_id": server_id,
                "deletion_event_id": deletion_event_id,
                "purged_at": now,
            },
            "created_at": now,
            "status": "pending",
            "available_at": now,
            "lease_id": None,
            "attempt_count": 0,
            "published_at": None,
            "failed_at": None,
            "last_error_code": None,
            "purge_after": None,
        }
    )

    envelope = json.loads(body)
    assert envelope["id"] == str(event_id)
    assert envelope["type"] == "communications.server_history_deleted.v1"
    assert UUID(envelope["payload"]["server_id"]) == server_id
    assert UUID(envelope["payload"]["deletion_event_id"]) == deletion_event_id
    assert "channel_id" not in envelope["payload"]


async def test_rabbitmq_work_consumer_dispatches_and_acknowledges_server_deletion() -> None:
    """ACK the broker delivery only after the durable server purge completes."""
    handler = AsyncMock()
    consumer = RabbitMQEventConsumer(
        RabbitMQSettings(host="localhost", user="test", password="pwd"), handler
    )
    message = AsyncMock()
    message.routing_key = "servers.server_deleted.v1"
    message.body = FIXTURE.read_bytes()

    await consumer._on_message(message)

    handler.handle_server_deletion.assert_awaited_once()
    message.ack.assert_awaited_once()
    message.nack.assert_not_awaited()


async def test_rabbitmq_revocation_consumer_dispatches_server_deletion() -> None:
    """Every process queue applies the canonical deletion to its local resources."""
    handler = AsyncMock()
    consumer = RabbitMQRevocationConsumer(
        RabbitMQSettings(host="localhost", user="test", password="pwd"), handler
    )
    envelope = ServerDeletedEventEnvelope.model_validate_json(FIXTURE.read_bytes())
    message = MagicMock()
    message.routing_key = envelope.type
    message.body = FIXTURE.read_bytes()
    message.process.return_value.__aenter__ = AsyncMock()
    message.process.return_value.__aexit__ = AsyncMock(return_value=False)

    await consumer._on_message(message)

    handler.handle_server_deletion.assert_awaited_once_with(envelope.payload.server_id, envelope.id)
    message.process.assert_called_once_with(requeue=True)


async def test_rabbitmq_revocation_consumer_discards_conflicting_server_deletion() -> None:
    """Keep the first terminal fence without infinitely requeueing a contradiction."""
    handler = AsyncMock()
    handler.handle_server_deletion.side_effect = ServerDeletionContractError("conflict")
    consumer = RabbitMQRevocationConsumer(
        RabbitMQSettings(host="localhost", user="test", password="pwd"), handler
    )
    message = MagicMock()
    message.routing_key = "servers.server_deleted.v1"
    message.body = FIXTURE.read_bytes()
    message.process.return_value.__aenter__ = AsyncMock()
    message.process.return_value.__aexit__ = AsyncMock(return_value=False)

    await consumer._on_message(message)

    handler.handle_server_deletion.assert_awaited_once()
    message.process.assert_called_once_with(requeue=True)


async def test_realtime_server_deletion_is_scoped_terminal_and_idempotent() -> None:
    """Withdraw only one server and reject every later local admission to it."""
    repository = AsyncMock()
    repository.server_is_deleted.return_value = False
    manager = ConnectionManager(MemoryFanoutAdapter(), repository=repository)
    manager.notification_feed = AsyncMock()
    manager.voice = AsyncMock()
    deleted_server, active_server = uuid4(), uuid4()
    deleted_channel, active_channel = uuid4(), uuid4()
    websocket = AsyncMock()

    await manager.subscribe(websocket, deleted_channel, server_id=deleted_server)
    await manager.subscribe(websocket, active_channel, server_id=active_server)
    deletion_event_id = uuid4()
    manager.notification_feed.revoke_server.side_effect = [{websocket}, set()]
    manager.voice.close_server.side_effect = [{websocket}, set()]

    await manager.handle_server_deletion(deleted_server, deletion_event_id)
    await manager.handle_server_deletion(deleted_server, deletion_event_id)

    assert not manager.is_subscribed(websocket, deleted_channel)
    assert manager.is_subscribed(websocket, active_channel)
    repository.fence_server_stream.assert_has_awaits(
        [
            call(deleted_server, deletion_event_id),
            call(deleted_server, deletion_event_id),
        ]
    )
    assert manager.notification_feed.revoke_server.await_count == 2
    assert manager.voice.close_server.await_count == 2
    websocket.send_json.assert_awaited_once_with(
        {
            "type": "error",
            "code": "server_deleted",
            "message": "Server deleted",
            "server_id": str(deleted_server),
        }
    )
    with pytest.raises(ServerDeletedError):
        await manager.subscribe(AsyncMock(), uuid4(), server_id=deleted_server)
    await manager.close()
