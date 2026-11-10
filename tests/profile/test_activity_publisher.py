"""The durable worker preserves event IDs and retries ambiguous broker outcomes."""

import json
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

from app.modules.identity.sessions.publisher import SessionRevocationPublication
from app.modules.profile.publisher import ActivityPreferencePublisherWorker


def transaction():
    user_id = uuid4()
    publication = SessionRevocationPublication(
        event_id=uuid4(),
        user_id=user_id,
        created_at=datetime.now(UTC),
        payload={
            "user_id": str(user_id),
            "activity_preference": "invisible",
            "activity_preference_version": "2",
        },
        attempt_count=0,
    )
    return SimpleNamespace(
        publication=publication,
        begin_attempt=Mock(return_value=1),
        mark_published=AsyncMock(),
        reschedule=AsyncMock(),
        mark_failed=AsyncMock(),
    )


async def test_confirmed_event_contains_exact_contract():
    tx = transaction()
    publisher = AsyncMock()
    worker = ActivityPreferencePublisherWorker(
        repository=AsyncMock(), event_publisher=publisher, batch_size=10, poll_interval_seconds=1
    )
    await worker._process(tx)
    event = publisher.publish.await_args.args[0]
    assert json.loads(event.body) == {
        "id": str(tx.publication.event_id),
        "type": "users.activity_preference_changed.v1",
        "occurred_at": tx.publication.created_at.isoformat(),
        "payload": tx.publication.payload,
    }
    tx.mark_published.assert_awaited_once()


async def test_broker_failure_retries_same_durable_event():
    tx = transaction()
    publisher = AsyncMock()
    publisher.publish.side_effect = RuntimeError("unavailable")
    worker = ActivityPreferencePublisherWorker(
        repository=AsyncMock(), event_publisher=publisher, batch_size=10, poll_interval_seconds=1
    )
    await worker._process(tx)
    tx.reschedule.assert_awaited_once_with(timedelta(seconds=1), "rabbitmq_unavailable")
    tx.mark_published.assert_not_awaited()


async def test_corrupt_event_is_not_published():
    tx = transaction()
    tx.publication.payload["activity_preference_version"] = "0"
    publisher = AsyncMock()
    worker = ActivityPreferencePublisherWorker(
        repository=AsyncMock(), event_publisher=publisher, batch_size=10, poll_interval_seconds=1
    )
    await worker._process(tx)
    tx.mark_failed.assert_awaited_once()
    publisher.publish.assert_not_awaited()
