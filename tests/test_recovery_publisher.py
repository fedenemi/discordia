import base64
import json
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID

import pytest

from app.modules.identity.recovery.publisher import (
    RECOVERY_EXPIRED_ERROR,
    RECOVERY_INVALID_ERROR,
    RECOVERY_PUBLISH_ERROR,
    RecoveryPublication,
    RecoveryPublisherWorker,
    serialize_recovery_event,
)

NOW = datetime(2026, 9, 17, 12, 0, tzinfo=UTC)
EVENT_ID = UUID("00000000-0000-4000-8000-000000000201")
USER_ID = UUID("00000000-0000-4000-8000-000000000202")
RESET_ID = UUID("00000000-0000-4000-8000-000000000203")
CIPHERTEXT = bytes(range(32))


def publication(**changes) -> RecoveryPublication:
    values = {
        "event_id": EVENT_ID,
        "user_id": USER_ID,
        "created_at": NOW,
        "expires_at": NOW + timedelta(hours=1),
        "payload": {
            "reset_id": str(RESET_ID),
            "expires_at": (NOW + timedelta(hours=1)).isoformat(),
            "protected_envelope": {
                "version": 1,
                "nonce": "AQIDBAUGBwgJCgsM",
            },
        },
        "encrypted_payload": CIPHERTEXT,
        "encryption_key_id": "recovery-key-v1",
        "attempt_count": 0,
        "claimed_at": NOW,
    }
    values.update(changes)
    return RecoveryPublication(**values)


class RecordingTransaction:
    def __init__(self, item: RecoveryPublication) -> None:
        self.publication = item
        self.attempts = 0
        self.published = False
        self.retry = None
        self.failed = None

    def begin_attempt(self) -> int:
        self.attempts += 1
        return self.publication.attempt_count + self.attempts

    async def mark_published(self) -> None:
        self.published = True

    async def reschedule(self, delay, error_code) -> None:
        self.retry = (delay, error_code)

    async def mark_failed(self, error_code) -> None:
        self.failed = error_code


class RecordingRepository:
    def __init__(self, *transactions: RecordingTransaction) -> None:
        self.transactions = list(transactions)

    @asynccontextmanager
    async def claim_next(self):
        yield self.transactions.pop(0) if self.transactions else None


class RecordingPublisher:
    def __init__(self, failure: Exception | None = None) -> None:
        self.failure = failure
        self.events = []

    async def publish(self, event) -> None:
        self.events.append(event)
        if self.failure is not None:
            raise self.failure


def worker(transaction, publisher):
    return RecoveryPublisherWorker(
        repository=RecordingRepository(transaction),
        event_publisher=publisher,
        batch_size=10,
        poll_interval_seconds=1,
    )


def test_serializes_exact_protected_notifications_contract() -> None:
    event = serialize_recovery_event(publication())
    document = json.loads(event.body)

    assert document == {
        "id": str(EVENT_ID),
        "type": "users.password_recovery_requested.v1",
        "occurred_at": "2026-09-17T12:00:00Z",
        "payload": {
            "user_id": str(USER_ID),
            "reset_id": str(RESET_ID),
            "expires_at": "2026-09-17T13:00:00Z",
            "protected_envelope": {
                "version": 1,
                "key_id": "recovery-key-v1",
                "nonce": "AQIDBAUGBwgJCgsM",
                "ciphertext": base64.urlsafe_b64encode(CIPHERTEXT).rstrip(b"=").decode(),
            },
        },
    }


def test_serialized_event_matches_cross_language_fixture() -> None:
    fixture = json.loads(
        (Path(__file__).parent / "fixtures/password_recovery_requested_v1.json").read_text()
    )
    expected = fixture["event"]
    item = publication(
        event_id=UUID(expected["id"]),
        user_id=UUID(expected["payload"]["user_id"]),
        created_at=datetime.fromisoformat(expected["occurred_at"]),
        expires_at=datetime.fromisoformat(expected["payload"]["expires_at"]),
        payload={
            "reset_id": expected["payload"]["reset_id"],
            "expires_at": datetime.fromisoformat(expected["payload"]["expires_at"]).isoformat(),
            "protected_envelope": {
                "version": 1,
                "nonce": expected["payload"]["protected_envelope"]["nonce"],
            },
        },
        encrypted_payload=base64.urlsafe_b64decode(
            expected["payload"]["protected_envelope"]["ciphertext"] + "="
        ),
    )

    assert json.loads(serialize_recovery_event(item).body) == expected


def test_retry_serialization_reuses_same_event_and_protected_bytes() -> None:
    first = serialize_recovery_event(publication(attempt_count=0))
    later = serialize_recovery_event(publication(attempt_count=42))

    assert later == first


@pytest.mark.asyncio
async def test_confirmed_event_marks_publication_complete() -> None:
    transaction = RecordingTransaction(publication())
    event_publisher = RecordingPublisher()

    assert await worker(transaction, event_publisher).run_once() == 1

    assert transaction.attempts == 1
    assert transaction.published is True
    assert transaction.retry is None
    assert len(event_publisher.events) == 1


@pytest.mark.asyncio
async def test_broker_failure_records_bounded_retry_without_losing_work(caplog) -> None:
    transaction = RecordingTransaction(publication(attempt_count=2))
    sensitive_failure = "broker rejected learner@example.com token-secret"
    event_publisher = RecordingPublisher(ConnectionError(sensitive_failure))

    await worker(transaction, event_publisher).run_once()

    assert transaction.published is False
    assert transaction.retry == (timedelta(seconds=4), RECOVERY_PUBLISH_ERROR)
    assert transaction.failed is None
    assert sensitive_failure not in caplog.text
    assert "learner@example.com" not in caplog.text


@pytest.mark.asyncio
async def test_expired_work_is_erased_without_a_broker_attempt() -> None:
    transaction = RecordingTransaction(publication(expires_at=NOW))
    event_publisher = RecordingPublisher()

    await worker(transaction, event_publisher).run_once()

    assert transaction.attempts == 0
    assert transaction.failed == RECOVERY_EXPIRED_ERROR
    assert event_publisher.events == []


@pytest.mark.asyncio
async def test_invalid_stored_envelope_becomes_explicit_terminal_work() -> None:
    transaction = RecordingTransaction(publication(encrypted_payload=None))
    event_publisher = RecordingPublisher()

    await worker(transaction, event_publisher).run_once()

    assert transaction.attempts == 0
    assert transaction.failed == RECOVERY_INVALID_ERROR
    assert event_publisher.events == []
