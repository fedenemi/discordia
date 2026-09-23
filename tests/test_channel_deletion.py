"""Unit test suite for DIS-166 channel deletion consumption, purging, and outbox retry."""

import asyncio
import json
from datetime import UTC, datetime
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.core.config import RabbitMQSettings
from app.integrations.rabbitmq import (
    RabbitMQEventConsumer,
)
from app.modules.messages.deletion import ChannelDeletionHandler
from app.modules.messages.exceptions import ChannelDeletionContractError
from app.modules.messages.outbox import OutboxProcessor
from app.modules.messages.schemas import (
    ChannelDeletedEventEnvelope,
    ChannelDeletedNotificationPayload,
)
from app.modules.realtime.adapter import MemoryFanoutAdapter
from app.modules.realtime.manager import ConnectionManager


def test_channel_deleted_contract_fixtures() -> None:
    """Validate valid text and voice channel deletion event fixtures."""
    now = datetime.now(UTC)
    payload_text = ChannelDeletedNotificationPayload(
        channel_id=uuid4(),
        server_id=uuid4(),
        channel_name="general-text",
        channel_kind="text",
        access_version=1,
        requested_by_user_id=uuid4(),
        requested_at=now,
    )
    envelope_text = ChannelDeletedEventEnvelope(
        id=uuid4(),
        type="servers.channel_deleted.v1",
        occurred_at=now,
        payload=payload_text,
    )
    assert envelope_text.type == "servers.channel_deleted.v1"
    assert envelope_text.payload.channel_kind == "text"

    payload_voice = ChannelDeletedNotificationPayload(
        channel_id=uuid4(),
        server_id=uuid4(),
        channel_name="lounge-voice",
        channel_kind="voice",
        access_version=2,
        requested_by_user_id=uuid4(),
        requested_at=now,
        extra_future_field="compatible",  # additive compatibility check
    )
    envelope_voice = ChannelDeletedEventEnvelope(
        id=uuid4(),
        type="servers.channel_deleted.v1",
        occurred_at=now,
        payload=payload_voice,
    )
    assert envelope_voice.payload.channel_kind == "voice"


def test_channel_deleted_contract_validation_rejections() -> None:
    """Reject invalid types, negative versions, naive dates, and invalid channel kinds."""
    now = datetime.now(UTC)
    naive_dt = datetime.now()  # no timezone

    # Naive requested_at
    with pytest.raises(ValidationError):
        ChannelDeletedNotificationPayload(
            channel_id=uuid4(),
            server_id=uuid4(),
            channel_name="chan",
            channel_kind="text",
            access_version=1,
            requested_by_user_id=uuid4(),
            requested_at=naive_dt,
        )

    # Negative access version
    with pytest.raises(ValidationError):
        ChannelDeletedNotificationPayload(
            channel_id=uuid4(),
            server_id=uuid4(),
            channel_name="chan",
            channel_kind="text",
            access_version=0,
            requested_by_user_id=uuid4(),
            requested_at=now,
        )

    # Invalid channel_kind
    with pytest.raises(ValidationError):
        ChannelDeletedNotificationPayload(
            channel_id=uuid4(),
            server_id=uuid4(),
            channel_name="chan",
            channel_kind="announcement",  # type: ignore[arg-type]
            access_version=1,
            requested_by_user_id=uuid4(),
            requested_at=now,
        )

    # Type mismatch in envelope
    with pytest.raises(ValidationError):
        ChannelDeletedEventEnvelope(
            id=uuid4(),
            type="servers.channel_updated.v1",  # type: ignore[arg-type]
            occurred_at=now,
            payload=ChannelDeletedNotificationPayload(
                channel_id=uuid4(),
                server_id=uuid4(),
                channel_name="chan",
                channel_kind="text",
                access_version=1,
                requested_by_user_id=uuid4(),
                requested_at=now,
            ),
        )


@pytest.mark.asyncio
async def test_channel_deletion_handler_orchestration() -> None:
    """Handler executes fence, batches in loop, and finalizes purge."""
    repo = AsyncMock()
    # Batch responses: 2 batches of messages, then 0; 1 batch of outbox, then 0
    repo.purge_channel_messages_batch.side_effect = [500, 120, 0]
    repo.purge_channel_outbox_batch.side_effect = [30, 0]

    handler = ChannelDeletionHandler(repo)
    channel_id = uuid4()
    server_id = uuid4()
    deletion_event_id = uuid4()
    envelope = ChannelDeletedEventEnvelope(
        id=deletion_event_id,
        occurred_at=datetime.now(UTC),
        payload=ChannelDeletedNotificationPayload(
            channel_id=channel_id,
            server_id=server_id,
            channel_name="chan",
            channel_kind="text",
            access_version=1,
            requested_by_user_id=uuid4(),
            requested_at=datetime.now(UTC),
        ),
    )

    await handler.handle_channel_deletion(envelope)

    repo.fence_channel_stream.assert_awaited_once_with(
        channel_id=channel_id,
        server_id=server_id,
        deletion_event_id=deletion_event_id,
    )
    assert repo.purge_channel_messages_batch.await_count == 3
    assert repo.purge_channel_outbox_batch.await_count == 2
    repo.finalize_channel_purge.assert_awaited_once()


@pytest.mark.asyncio
async def test_rabbitmq_event_consumer_success_acks() -> None:
    """Successful processing sends transport ACK."""
    settings = RabbitMQSettings(
        host="localhost",
        user="test",
        password="pwd",  # type: ignore[arg-type]
        events_queue_name="communications.events",
    )
    handler = AsyncMock()
    consumer = RabbitMQEventConsumer(settings, handler)

    message = AsyncMock()
    message.routing_key = "servers.channel_deleted.v1"
    now_iso = datetime.now(UTC).isoformat()
    channel_id = uuid4()
    server_id = uuid4()
    event_id = uuid4()
    body_data = {
        "id": str(event_id),
        "type": "servers.channel_deleted.v1",
        "occurred_at": now_iso,
        "payload": {
            "channel_id": str(channel_id),
            "server_id": str(server_id),
            "channel_name": "general",
            "channel_kind": "text",
            "access_version": 1,
            "requested_by_user_id": str(uuid4()),
            "requested_at": now_iso,
        },
    }
    message.body = json.dumps(body_data).encode("utf-8")

    await consumer._on_message(message)

    handler.handle_channel_deletion.assert_awaited_once()
    message.ack.assert_awaited_once()
    message.nack.assert_not_awaited()


@pytest.mark.asyncio
async def test_rabbitmq_event_consumer_transient_failure_requeues() -> None:
    """Transient handler failure sleeps 1s and nacks with requeue=True."""
    settings = RabbitMQSettings(
        host="localhost",
        user="test",
        password="pwd",  # type: ignore[arg-type]
        events_queue_name="communications.events",
    )
    handler = AsyncMock()
    handler.handle_channel_deletion.side_effect = RuntimeError("Database unreachable")
    consumer = RabbitMQEventConsumer(settings, handler)

    message = AsyncMock()
    message.routing_key = "servers.channel_deleted.v1"
    now_iso = datetime.now(UTC).isoformat()
    body_data = {
        "id": str(uuid4()),
        "type": "servers.channel_deleted.v1",
        "occurred_at": now_iso,
        "payload": {
            "channel_id": str(uuid4()),
            "server_id": str(uuid4()),
            "channel_name": "general",
            "channel_kind": "text",
            "access_version": 1,
            "requested_by_user_id": str(uuid4()),
            "requested_at": now_iso,
        },
    }
    message.body = json.dumps(body_data).encode("utf-8")

    # Patch asyncio.sleep so the test runs instantly
    sleep_mock = AsyncMock()
    asyncio_sleep = asyncio.sleep
    asyncio.sleep = sleep_mock
    try:
        await consumer._on_message(message)
    finally:
        asyncio.sleep = asyncio_sleep

    sleep_mock.assert_awaited_once_with(1.0)
    message.nack.assert_awaited_once_with(requeue=True)
    message.ack.assert_not_awaited()


@pytest.mark.asyncio
async def test_rabbitmq_event_consumer_poison_message_routes_to_failed_queue() -> None:
    """Malformed schema or contract contradiction routes to failed queue and ACKs original."""
    settings = RabbitMQSettings(
        host="localhost",
        user="test",
        password="pwd",  # type: ignore[arg-type]
        events_queue_name="communications.events",
    )
    handler = AsyncMock()
    consumer = RabbitMQEventConsumer(settings, handler)
    consumer._publish_to_failed_queue = AsyncMock()  # type: ignore[method-assign]

    # Test 1: Invalid JSON
    msg1 = AsyncMock()
    msg1.routing_key = "servers.channel_deleted.v1"
    msg1.body = b"not json"
    await consumer._on_message(msg1)
    consumer._publish_to_failed_queue.assert_awaited()
    msg1.ack.assert_awaited_once()

    # Test 2: Routing key mismatch
    consumer._publish_to_failed_queue.reset_mock()
    msg2 = AsyncMock()
    msg2.routing_key = "servers.channel_deleted.v1"
    msg2.body = json.dumps({"type": "other.event"}).encode("utf-8")
    await consumer._on_message(msg2)
    consumer._publish_to_failed_queue.assert_awaited()
    msg2.ack.assert_awaited_once()

    # Test 3: Contract contradiction raised by handler
    consumer._publish_to_failed_queue.reset_mock()
    handler.handle_channel_deletion.side_effect = ChannelDeletionContractError("Invalid server")
    msg3 = AsyncMock()
    msg3.routing_key = "servers.channel_deleted.v1"
    now_iso = datetime.now(UTC).isoformat()
    msg3.body = json.dumps(
        {
            "id": str(uuid4()),
            "type": "servers.channel_deleted.v1",
            "occurred_at": now_iso,
            "payload": {
                "channel_id": str(uuid4()),
                "server_id": str(uuid4()),
                "channel_name": "general",
                "channel_kind": "text",
                "access_version": 1,
                "requested_by_user_id": str(uuid4()),
                "requested_at": now_iso,
            },
        }
    ).encode("utf-8")
    await consumer._on_message(msg3)
    consumer._publish_to_failed_queue.assert_awaited()
    msg3.ack.assert_awaited_once()


@pytest.mark.asyncio
async def test_connection_manager_realtime_channel_eviction() -> None:
    """Channel deletion evicts only the affected channel and notifies sockets."""
    adapter = MemoryFanoutAdapter()
    repo = AsyncMock()
    manager = ConnectionManager(adapter, repository=repo)

    ws1 = AsyncMock()
    ws2 = AsyncMock()
    channel_a = uuid4()
    channel_b = uuid4()

    await manager.subscribe(ws1, channel_a)
    await manager.subscribe(ws2, channel_a)
    await manager.subscribe(ws1, channel_b)

    assert manager.is_subscribed(ws1, channel_a) is True
    assert manager.is_subscribed(ws2, channel_a) is True
    assert manager.is_subscribed(ws1, channel_b) is True

    # Evict channel_a
    deletion_event_id = uuid4()
    server_id = uuid4()
    await manager.handle_channel_deletion(channel_a, server_id, deletion_event_id)

    repo.fence_channel_stream.assert_awaited_once_with(
        channel_id=channel_a,
        server_id=server_id,
        deletion_event_id=deletion_event_id,
    )

    # channel_a subscriptions removed
    assert manager.is_subscribed(ws1, channel_a) is False
    assert manager.is_subscribed(ws2, channel_a) is False
    # channel_b subscription remains intact
    assert manager.is_subscribed(ws1, channel_b) is True

    # Check notification sent to ws1 and ws2
    assert ws1.send_json.await_count == 1
    assert ws2.send_json.await_count == 1
    sent_payload = ws1.send_json.await_args.args[0]
    assert sent_payload["code"] == "channel_deleted"
    assert sent_payload["channel_id"] == str(channel_a)

    # Calling deletion a second time is safe
    await manager.handle_channel_deletion(channel_a, server_id, deletion_event_id)


@pytest.mark.asyncio
async def test_outbox_processor_channel_history_deleted_retry_policy() -> None:
    """Channel history deleted acknowledgement is not marked failed when reaching max_attempts."""
    database = AsyncMock()
    publisher = AsyncMock()
    publisher.publish.side_effect = RuntimeError("Broker down")

    processor = OutboxProcessor(
        database=database,
        publisher=publisher,
        events_exchange="discordia.events",
        poll_interval_seconds=1.0,
        lease_duration_seconds=30.0,
        batch_size=10,
        max_attempts=3,
    )

    now = datetime.now(UTC)
    doc_ack = {
        "_id": uuid4(),
        "lease_id": uuid4(),
        "created_at": now,
        "event_type": "communications.channel_history_deleted.v1",
        "attempt_count": 3,  # Reached max_attempts!
        "payload": {
            "server_id": uuid4(),
            "channel_id": uuid4(),
            "deletion_event_id": uuid4(),
            "purged_at": now,
        },
    }
    database.message_outbox.find_one_and_update.return_value = doc_ack

    await processor.process_one()

    # Verify it updated with available_at (pending retry) instead of status='failed'
    update_args = database.message_outbox.update_one.await_args
    set_dict = update_args.args[1]["$set"]
    assert "available_at" in set_dict
    assert "status" not in set_dict  # Did not transition to failed!

    # Now verify that a message_created event DOES transition to failed
    doc_msg = {
        "_id": uuid4(),
        "lease_id": uuid4(),
        "created_at": now,
        "event_type": "communications.message_created.v1",
        "attempt_count": 3,  # Reached max_attempts!
        "payload": {
            "server_id": uuid4(),
            "channel_id": uuid4(),
            "message_id": uuid4(),
            "author_id": uuid4(),
            "sequence": 1,
            "created_at": now,
        },
    }
    database.message_outbox.find_one_and_update.return_value = doc_msg

    await processor.process_one()

    update_args_msg = database.message_outbox.update_one.await_args
    set_dict_msg = update_args_msg.args[1]["$set"]
    assert set_dict_msg.get("status") == "failed"
