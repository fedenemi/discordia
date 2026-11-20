"""Unit tests for OutboxProcessor and outbox event serialization."""

import asyncio
import json
from datetime import UTC, datetime
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock
from uuid import UUID, uuid4

import pytest
from bson.int64 import Int64

from app.core.config import RabbitMQSettings
from app.integrations.rabbitmq import MemoryEventPublisher, RabbitMQEventPublisher
from app.modules.calls.repository import ring_ended_event, ringing_event
from app.modules.calls.schemas import CallRecord
from app.modules.messages.direct_repository import _created_event
from app.modules.messages.documents import MessageOutboxDocument
from app.modules.messages.outbox import OutboxProcessor, serialize_outbox_event
from tests.mention_fixtures import recipient

DIRECT_MESSAGE_FIXTURE = Path(__file__).parent / "fixtures/dis-78/direct-message-created.json"
CALL_FIXTURES = Path(__file__).parent / "fixtures/dis-396"


def _sample_message_created_outbox_doc(
    *,
    outbox_id: UUID | None = None,
    sequence: int = 10,
    status: str = "pending",
    attempt_count: int = 0,
) -> MessageOutboxDocument:
    now = datetime.now(UTC)
    srv_id = uuid4()
    chan_id = uuid4()
    msg_id = uuid4()
    auth_id = uuid4()
    return {
        "_id": outbox_id or uuid4(),
        "server_id": srv_id,
        "channel_id": chan_id,
        "event_type": "communications.message_created.v1",
        "payload": {
            "server_id": srv_id,
            "channel_id": chan_id,
            "message_id": msg_id,
            "author_id": auth_id,
            "sequence": sequence,
            "created_at": now,
        },
        "created_at": now,
        "status": status,
        "available_at": now,
        "lease_id": None,
        "attempt_count": attempt_count,
        "published_at": None,
        "failed_at": None,
        "last_error_code": None,
        "purge_after": None,
    }


def _sample_moderator_deletion_outbox_doc(*, attempt_count: int = 0) -> MessageOutboxDocument:
    now = datetime.now(UTC)
    server_id, channel_id, message_id, actor_id, target_id = (uuid4() for _ in range(5))
    return {
        "_id": uuid4(),
        "server_id": server_id,
        "channel_id": channel_id,
        "event_type": "communications.message_deleted_by_moderator.v1",
        "payload": {
            "server_id": server_id,
            "channel_id": channel_id,
            "message_id": message_id,
            "actor_user_id": actor_id,
            "target_user_id": target_id,
            "deleted_at": now,
        },
        "created_at": now,
        "status": "pending",
        "available_at": now,
        "lease_id": None,
        "attempt_count": attempt_count,
        "published_at": None,
        "failed_at": None,
        "last_error_code": None,
        "purge_after": None,
    }


def _sample_message_mentions_created_outbox_doc(
    *,
    outbox_id: UUID | None = None,
    sequence: int = 10,
    status: str = "pending",
    attempt_count: int = 0,
) -> MessageOutboxDocument:
    now = datetime.now(UTC)
    server_id = uuid4()
    channel_id = uuid4()
    message_id = uuid4()
    recipient_id = uuid4()
    return {
        "_id": outbox_id or uuid4(),
        "server_id": server_id,
        "channel_id": channel_id,
        "event_type": "communications.message_mentions_created.v1",
        "payload": {
            "server_id": server_id,
            "channel_id": channel_id,
            "message_id": message_id,
            "sequence": sequence,
            "recipients": [recipient(recipient_id)],
        },
        "created_at": now,
        "status": status,
        "available_at": now,
        "lease_id": None,
        "attempt_count": attempt_count,
        "published_at": None,
        "failed_at": None,
        "last_error_code": None,
        "purge_after": None,
    }


def test_serialize_message_created_event_envelope() -> None:
    doc = _sample_message_created_outbox_doc(sequence=42)
    serialized_bytes = serialize_outbox_event(doc)
    data = json.loads(serialized_bytes.decode("utf-8"))

    assert data["id"] == str(doc["_id"])
    assert data["type"] == "communications.message_created.v1"
    assert "occurred_at" in data

    payload = data["payload"]
    assert payload["server_id"] == str(doc["server_id"])
    assert payload["channel_id"] == str(doc["channel_id"])
    assert payload["author_id"] == str(doc["payload"]["author_id"])
    assert payload["message_id"] == str(doc["payload"]["message_id"])
    # Decimal string encoding for Notifications contract compatibility
    assert payload["sequence"] == "42"
    assert "created_at" in payload


def test_serialize_message_mentions_created_event_envelope() -> None:
    now = datetime.now(UTC)
    doc_id = uuid4()
    server_id = uuid4()
    channel_id = uuid4()
    message_id = uuid4()
    recipients = [recipient(), recipient()]

    doc: MessageOutboxDocument = {
        "_id": doc_id,
        "server_id": server_id,
        "channel_id": channel_id,
        "event_type": "communications.message_mentions_created.v1",
        "payload": {
            "server_id": server_id,
            "channel_id": channel_id,
            "message_id": message_id,
            "sequence": "123",
            "recipients": recipients,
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

    serialized_bytes = serialize_outbox_event(doc)
    data = json.loads(serialized_bytes.decode("utf-8"))

    assert data["id"] == str(doc_id)
    assert data["type"] == "communications.message_mentions_created.v1"
    assert "occurred_at" in data

    payload = data["payload"]
    assert payload["server_id"] == str(server_id)
    assert payload["channel_id"] == str(channel_id)
    assert payload["message_id"] == str(message_id)
    assert payload["sequence"] == "123"
    assert payload["recipients"] == [{k: str(v) for k, v in r.items()} for r in recipients]


def test_serialize_channel_history_deleted_event() -> None:
    now = datetime.now(UTC)
    del_event_id = uuid4()
    doc: MessageOutboxDocument = {
        "_id": uuid4(),
        "server_id": uuid4(),
        "channel_id": uuid4(),
        "event_type": "communications.channel_history_deleted.v1",
        "payload": {
            "server_id": uuid4(),
            "channel_id": uuid4(),
            "deletion_event_id": del_event_id,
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

    serialized_bytes = serialize_outbox_event(doc)
    data = json.loads(serialized_bytes.decode("utf-8"))
    assert data["type"] == "communications.channel_history_deleted.v1"
    assert data["payload"]["deletion_event_id"] == str(del_event_id)


def test_serialize_moderator_deletion_matches_servers_contract_without_content() -> None:
    doc = _sample_moderator_deletion_outbox_doc()

    data = json.loads(serialize_outbox_event(doc))

    assert data == {
        "id": str(doc["_id"]),
        "type": "communications.message_deleted_by_moderator.v1",
        "occurred_at": doc["created_at"].isoformat().replace("+00:00", "Z"),
        "payload": {
            "server_id": str(doc["payload"]["server_id"]),
            "channel_id": str(doc["payload"]["channel_id"]),
            "message_id": str(doc["payload"]["message_id"]),
            "actor_user_id": str(doc["payload"]["actor_user_id"]),
            "target_user_id": str(doc["payload"]["target_user_id"]),
            "deleted_at": doc["payload"]["deleted_at"].isoformat().replace("+00:00", "Z"),
        },
    }
    assert "content" not in data["payload"]


def _direct_message_outbox_doc(*, attempt_count: int = 0) -> MessageOutboxDocument:
    """Build the outbox row the DM send transaction stages for the canonical inputs."""
    fixture = json.loads(DIRECT_MESSAGE_FIXTURE.read_text(encoding="utf-8"))
    payload = fixture["payload"]
    message = {
        "_id": UUID(payload["message_id"]),
        "conversation_id": UUID(payload["conversation_id"]),
        "author_id": UUID(payload["author_id"]),
        "recipient_id": UUID(payload["recipient_id"]),
        "client_message_id": uuid4(),
        "digest": "0" * 64,
        "content": "private text that must stay in direct_messages",
        "sequence": Int64(1),
        "created_at": datetime(2026, 11, 11, 12, 0, tzinfo=UTC),
        "revision": Int64(0),
    }
    return {**_created_event(message), "_id": UUID(fixture["id"]), "attempt_count": attempt_count}


def test_direct_message_event_bytes_match_canonical_contract_fixture() -> None:
    fixture = json.loads(DIRECT_MESSAGE_FIXTURE.read_text(encoding="utf-8"))
    doc = _direct_message_outbox_doc()

    body = serialize_outbox_event(doc)

    assert "server_id" not in doc and "channel_id" not in doc
    assert json.loads(body) == fixture
    assert body == json.dumps(fixture, separators=(",", ":")).encode("utf-8")
    for private in (b"private text", b"digest", b"client_message_id", b"content"):
        assert private not in body


@pytest.mark.parametrize(
    "corruption",
    [
        {"recipient_id": UUID("78000000-0000-4000-8000-000000000004")},
        {"sequence": "0"},
        {"sequence": Int64(1)},
        {"sequence": "9223372036854775808"},
        {"author_id": "78000000-0000-4000-8000-000000000004"},
    ],
)
def test_direct_message_event_rejects_corrupt_rows_instead_of_publishing(corruption) -> None:
    doc = _direct_message_outbox_doc()
    doc["payload"] = {**doc["payload"], **corruption}

    with pytest.raises(ValueError):
        serialize_outbox_event(doc)


@pytest.mark.asyncio
async def test_direct_message_event_uses_mandatory_routing_and_retries_durably() -> None:
    doc = _direct_message_outbox_doc(attempt_count=5)
    database = MagicMock()
    database.message_outbox.find_one_and_update = AsyncMock(return_value=doc)
    database.message_outbox.update_one = AsyncMock()
    publisher = AsyncMock()
    publisher.publish.side_effect = RuntimeError("Broker returned unroutable event")
    processor = OutboxProcessor(database=database, publisher=publisher, max_attempts=5)

    assert await processor.process_one() is True

    exchange, routing_key, _body = publisher.publish.await_args.args
    assert (exchange, routing_key) == (
        "discordia.events",
        "communications.direct_message_created.v1",
    )
    assert publisher.publish.await_args.kwargs.get("mandatory") is True
    update = database.message_outbox.update_one.await_args.args[1]["$set"]
    assert "status" not in update
    assert update["last_error_code"] == "RuntimeError"


def test_serialize_rejects_unsupported_event_type() -> None:
    doc = _sample_message_created_outbox_doc()
    doc["event_type"] = "unknown.event.type"  # type: ignore[typeddict-item]
    with pytest.raises(ValueError, match="Unsupported outbox event type"):
        serialize_outbox_event(doc)


@pytest.mark.asyncio
async def test_process_one_returns_false_when_no_pending_events() -> None:
    database = MagicMock()
    database.message_outbox.find_one_and_update = AsyncMock(return_value=None)
    publisher = MemoryEventPublisher()

    processor = OutboxProcessor(database=database, publisher=publisher)
    result = await processor.process_one()

    assert result is False
    assert len(publisher.published_events) == 0


@pytest.mark.asyncio
async def test_process_one_publishes_and_marks_published() -> None:
    doc = _sample_message_created_outbox_doc(sequence=1, attempt_count=1)
    database = MagicMock()
    database.message_outbox.find_one_and_update = AsyncMock(return_value=doc)
    database.message_outbox.update_one = AsyncMock()

    publisher = MemoryEventPublisher()
    processor = OutboxProcessor(
        database=database,
        publisher=publisher,
        events_exchange="test.events",
    )

    result = await processor.process_one()

    assert result is True
    assert len(publisher.published_events) == 1
    exchange, routing_key, body = publisher.published_events[0]
    assert exchange == "test.events"
    assert routing_key == "communications.message_created.v1"

    data = json.loads(body.decode("utf-8"))
    assert data["payload"]["sequence"] == "1"

    database.message_outbox.update_one.assert_awaited_once()
    call_args = database.message_outbox.update_one.call_args
    filter_query = call_args[0][0]
    update_doc = call_args[0][1]

    assert filter_query["_id"] == doc["_id"]
    assert update_doc["$set"]["status"] == "published"
    assert update_doc["$set"]["published_at"] is not None
    assert update_doc["$set"]["purge_after"] is not None
    assert update_doc["$set"]["lease_id"] is None


@pytest.mark.asyncio
async def test_process_one_schedules_backoff_on_transient_failure() -> None:
    doc = _sample_message_created_outbox_doc(sequence=1, attempt_count=1)
    database = MagicMock()
    database.message_outbox.find_one_and_update = AsyncMock(return_value=doc)
    database.message_outbox.update_one = AsyncMock()

    publisher = AsyncMock()
    publisher.publish.side_effect = RuntimeError("Broker connection timeout")

    processor = OutboxProcessor(
        database=database,
        publisher=publisher,
        max_attempts=5,
    )

    result = await processor.process_one()

    assert result is True
    database.message_outbox.update_one.assert_awaited_once()
    update_doc = database.message_outbox.update_one.call_args[0][1]["$set"]

    assert "available_at" in update_doc
    assert update_doc["lease_id"] is None
    assert update_doc["last_error_code"] == "RuntimeError"
    assert "status" not in update_doc  # Status remains pending


@pytest.mark.asyncio
async def test_process_one_marks_failed_when_max_attempts_exhausted() -> None:
    doc = _sample_message_created_outbox_doc(sequence=1, attempt_count=5)
    database = MagicMock()
    database.message_outbox.find_one_and_update = AsyncMock(return_value=doc)
    database.message_outbox.update_one = AsyncMock()

    publisher = AsyncMock()
    publisher.publish.side_effect = RuntimeError("Permanent broker failure")

    processor = OutboxProcessor(
        database=database,
        publisher=publisher,
        max_attempts=5,
    )

    result = await processor.process_one()

    assert result is True
    database.message_outbox.update_one.assert_awaited_once()
    update_doc = database.message_outbox.update_one.call_args[0][1]["$set"]

    assert update_doc["status"] == "failed"
    assert update_doc["failed_at"] is not None
    assert update_doc["lease_id"] is None
    assert update_doc["last_error_code"] == "RuntimeError"
    assert update_doc["purge_after"] is None


@pytest.mark.asyncio
async def test_moderator_audit_retries_after_normal_attempt_limit() -> None:
    doc = _sample_moderator_deletion_outbox_doc(attempt_count=5)
    database = MagicMock()
    database.message_outbox.find_one_and_update = AsyncMock(return_value=doc)
    database.message_outbox.update_one = AsyncMock()
    publisher = AsyncMock()
    publisher.publish.side_effect = RuntimeError("Broker connection timeout")
    processor = OutboxProcessor(database=database, publisher=publisher, max_attempts=5)

    assert await processor.process_one() is True

    update = database.message_outbox.update_one.await_args.args[1]["$set"]
    assert "status" not in update
    assert update["lease_id"] is None
    assert update["last_error_code"] == "RuntimeError"


@pytest.mark.asyncio
async def test_message_mentions_created_uses_mandatory_routing() -> None:
    doc = _sample_message_mentions_created_outbox_doc()
    database = MagicMock()
    database.message_outbox.find_one_and_update = AsyncMock(return_value=doc)
    database.message_outbox.update_one = AsyncMock()
    publisher = AsyncMock()
    processor = OutboxProcessor(database=database, publisher=publisher)

    assert await processor.process_one() is True

    publisher.publish.assert_awaited_once()
    assert publisher.publish.await_args.kwargs.get("mandatory") is True


@pytest.mark.asyncio
async def test_message_created_does_not_use_mandatory_routing() -> None:
    doc = _sample_message_created_outbox_doc()
    database = MagicMock()
    database.message_outbox.find_one_and_update = AsyncMock(return_value=doc)
    database.message_outbox.update_one = AsyncMock()
    publisher = AsyncMock()
    processor = OutboxProcessor(database=database, publisher=publisher)

    assert await processor.process_one() is True

    publisher.publish.assert_awaited_once()
    assert publisher.publish.await_args.kwargs.get("mandatory") is False


@pytest.mark.asyncio
async def test_mentions_created_retries_durably_without_failing_at_limit() -> None:
    doc = _sample_message_mentions_created_outbox_doc(attempt_count=5)
    database = MagicMock()
    database.message_outbox.find_one_and_update = AsyncMock(return_value=doc)
    database.message_outbox.update_one = AsyncMock()
    publisher = AsyncMock()
    publisher.publish.side_effect = RuntimeError("Broker unroutable or down")
    processor = OutboxProcessor(database=database, publisher=publisher, max_attempts=5)

    assert await processor.process_one() is True

    update = database.message_outbox.update_one.await_args.args[1]["$set"]
    assert "status" not in update
    assert update["lease_id"] is None
    assert update["last_error_code"] == "RuntimeError"
    assert "available_at" in update


@pytest.mark.asyncio
async def test_process_batch_processes_until_empty() -> None:
    doc1 = _sample_message_created_outbox_doc(sequence=1, attempt_count=1)
    doc2 = _sample_message_created_outbox_doc(sequence=2, attempt_count=1)

    database = MagicMock()
    database.message_outbox.find_one_and_update = AsyncMock(side_effect=[doc1, doc2, None])
    database.message_outbox.update_one = AsyncMock()

    publisher = MemoryEventPublisher()
    processor = OutboxProcessor(database=database, publisher=publisher, batch_size=10)

    count = await processor.process_batch()

    assert count == 2
    assert len(publisher.published_events) == 2


@pytest.mark.asyncio
async def test_start_and_stop_lifecycle() -> None:
    database = MagicMock()
    database.message_outbox.find_one_and_update = AsyncMock(return_value=None)
    publisher = MemoryEventPublisher()

    processor = OutboxProcessor(
        database=database,
        publisher=publisher,
        poll_interval_seconds=0.01,
    )

    task = processor.start()
    assert not task.done()
    await asyncio.sleep(0.02)
    await processor.stop()
    assert task.done()


@pytest.mark.asyncio
async def test_rabbitmq_event_publisher_lifecycle(monkeypatch: pytest.MonkeyPatch) -> None:
    settings = RabbitMQSettings(
        host="rabbitmq.local",
        user="test_user",
        password="test_password",
        tls=True,
    )
    mock_exchange = AsyncMock()
    mock_channel = AsyncMock()
    mock_channel.declare_exchange = AsyncMock(return_value=mock_exchange)
    mock_channel.is_closed = False

    mock_connection = AsyncMock()
    mock_connection.channel = AsyncMock(return_value=mock_channel)
    mock_connection.is_closed = False

    connect = AsyncMock(return_value=mock_connection)
    monkeypatch.setattr("aio_pika.connect_robust", connect)

    publisher = RabbitMQEventPublisher(settings)
    await publisher.publish("discordia.events", "test.key", b"test_payload")

    mock_channel.declare_exchange.assert_awaited_once()
    mock_exchange.publish.assert_awaited_once()
    assert connect.await_args.kwargs["ssl"] is True

    await publisher.close()
    mock_channel.close.assert_awaited_once()
    mock_connection.close.assert_awaited_once()


def _canonical_call(**changes) -> CallRecord:
    """Build the call the two DIS-396 contract fixtures describe."""
    fixture = json.loads((CALL_FIXTURES / "private-call-ringing.json").read_text("utf-8"))
    payload = fixture["payload"]
    started = datetime(2026, 11, 19, 12, 0, tzinfo=UTC)
    caller, callee = UUID(payload["caller_id"]), UUID(payload["callee_id"])
    return CallRecord(
        id=UUID(payload["call_id"]),
        conversation_id=UUID(payload["conversation_id"]),
        request_id=uuid4(),
        caller_id=caller,
        callee_id=callee,
        participants=(caller, callee),
        caller_endpoint=uuid4(),
        created_at=started,
        ring_deadline=datetime(2026, 11, 19, 12, 0, 30, tzinfo=UTC),
        caller_expires_at=datetime(2026, 11, 19, 12, 0, 15, tzinfo=UTC),
        expires_at=datetime(2026, 11, 19, 12, 0, 15, tzinfo=UTC),
        **changes,
    )


def _call_outbox_doc(name: str) -> tuple[dict, MessageOutboxDocument]:
    """Pair a contract fixture with the outbox row the call write stages for it."""
    fixture = json.loads((CALL_FIXTURES / name).read_text("utf-8"))
    answered_at = datetime(2026, 11, 19, 12, 0, 12, tzinfo=UTC)
    if fixture["type"].endswith("ringing.v1"):
        doc = ringing_event(_canonical_call())
    else:
        answered = _canonical_call(
            state="active", revision=1, callee_endpoint=uuid4(), callee_expires_at=answered_at
        )
        doc = ring_ended_event(answered, answered_at)
    return fixture, {**doc, "_id": UUID(fixture["id"])}


@pytest.mark.parametrize("name", ["private-call-ringing.json", "private-call-ring-ended.json"])
def test_private_call_ring_event_bytes_match_canonical_contract_fixture(name) -> None:
    fixture, doc = _call_outbox_doc(name)

    body = serialize_outbox_event(doc)

    assert "server_id" not in doc and "channel_id" not in doc
    assert json.loads(body) == fixture
    assert body == json.dumps(fixture, separators=(",", ":")).encode("utf-8")
    for private in (b"endpoint", b"request_id", b"expires_at", b"revision"):
        assert private not in body


@pytest.mark.parametrize(
    ("reason", "outcome"),
    [
        ("rejected", "rejected"),
        ("cancelled", "cancelled"),
        ("no_answer", "no_answer"),
        ("disconnected", "disconnected"),
        ("transport_unavailable", "transport_unavailable"),
    ],
)
def test_terminal_ring_end_reports_the_call_end_reason(reason, outcome) -> None:
    ended_at = datetime(2026, 11, 19, 12, 0, 30, tzinfo=UTC)
    ended = _canonical_call(state="ended", revision=1, reason=reason, ended_at=ended_at)

    doc = ring_ended_event(ended, ended_at)

    assert doc["payload"]["outcome"] == outcome
    assert json.loads(serialize_outbox_event(doc))["payload"]["outcome"] == outcome


@pytest.mark.parametrize(
    ("name", "corruption"),
    [
        ("private-call-ringing.json", {"callee_id": UUID("39600000-0000-4000-8000-000000000004")}),
        ("private-call-ringing.json", {"call_id": "39600000-0000-4000-8000-000000000002"}),
        (
            "private-call-ringing.json",
            {"ring_deadline": datetime(2026, 11, 19, 11, 59, tzinfo=UTC)},
        ),
        ("private-call-ring-ended.json", {"outcome": "hung_up"}),
        ("private-call-ring-ended.json", {"ended_at": datetime(2026, 11, 19, 12, 0, 12)}),
    ],
)
def test_private_call_ring_event_rejects_corrupt_rows_instead_of_publishing(
    name, corruption
) -> None:
    _, doc = _call_outbox_doc(name)
    doc["payload"] = {**doc["payload"], **corruption}

    with pytest.raises(ValueError):
        serialize_outbox_event(doc)


def test_private_call_ring_event_never_copies_unexpected_row_fields() -> None:
    _, doc = _call_outbox_doc("private-call-ringing.json")
    doc["payload"] = {**doc["payload"], "caller_endpoint": uuid4(), "sdp": "v=0"}

    body = serialize_outbox_event(doc)

    assert b"caller_endpoint" not in body and b"sdp" not in body


@pytest.mark.asyncio
@pytest.mark.parametrize("name", ["private-call-ringing.json", "private-call-ring-ended.json"])
async def test_private_call_ring_event_uses_mandatory_routing_and_retries_durably(name) -> None:
    fixture, doc = _call_outbox_doc(name)
    doc["attempt_count"] = 5
    database = MagicMock()
    database.message_outbox.find_one_and_update = AsyncMock(return_value=doc)
    database.message_outbox.update_one = AsyncMock()
    publisher = AsyncMock()
    publisher.publish.side_effect = RuntimeError("Broker returned unroutable event")
    processor = OutboxProcessor(database=database, publisher=publisher, max_attempts=5)

    assert await processor.process_one() is True

    exchange, routing_key, _body = publisher.publish.await_args.args
    assert (exchange, routing_key) == ("discordia.events", fixture["type"])
    assert publisher.publish.await_args.kwargs.get("mandatory") is True
    update = database.message_outbox.update_one.await_args.args[1]["$set"]
    assert "status" not in update
