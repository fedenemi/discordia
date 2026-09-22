"""Unit tests for durable session-revocation publication."""

import json
from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import pytest

from app.modules.identity.sessions.publisher import (
    SessionRevocationPublication,
    SessionRevocationPublisherWorker,
    serialize_session_revocation_event,
)


def _publication() -> SessionRevocationPublication:
    user_id = uuid4()
    session_id = uuid4()
    revoked_at = datetime.now(UTC)
    return SessionRevocationPublication(
        event_id=uuid4(),
        user_id=user_id,
        created_at=revoked_at,
        payload={
            "user_id": str(user_id),
            "session_id": str(session_id),
            "revoked_at": revoked_at.isoformat(),
        },
        attempt_count=0,
    )


def test_serialize_session_revocation_event_preserves_public_contract() -> None:
    publication = _publication()

    event = serialize_session_revocation_event(publication)
    body = json.loads(event.body)

    assert event.event_id == publication.event_id
    assert event.event_type == "users.session_revoked.v1"
    assert body["payload"] == publication.payload


@pytest.mark.asyncio
async def test_worker_marks_confirmed_revocation_published() -> None:
    transaction = SimpleNamespace(
        publication=_publication(),
        begin_attempt=Mock(return_value=1),
        mark_published=AsyncMock(),
        reschedule=AsyncMock(),
        mark_failed=AsyncMock(),
    )
    event_publisher = AsyncMock()
    worker = SessionRevocationPublisherWorker(
        repository=AsyncMock(),
        event_publisher=event_publisher,
        batch_size=10,
        poll_interval_seconds=1,
    )

    await worker._process(transaction)

    event_publisher.publish.assert_awaited_once()
    transaction.mark_published.assert_awaited_once_with()
    transaction.reschedule.assert_not_awaited()


@pytest.mark.asyncio
async def test_worker_reschedules_unconfirmed_revocation() -> None:
    transaction = SimpleNamespace(
        publication=_publication(),
        begin_attempt=Mock(return_value=1),
        mark_published=AsyncMock(),
        reschedule=AsyncMock(),
        mark_failed=AsyncMock(),
    )
    event_publisher = AsyncMock()
    event_publisher.publish.side_effect = RuntimeError("broker unavailable")
    worker = SessionRevocationPublisherWorker(
        repository=AsyncMock(),
        event_publisher=event_publisher,
        batch_size=10,
        poll_interval_seconds=1,
    )

    await worker._process(transaction)

    transaction.mark_published.assert_not_awaited()
    transaction.reschedule.assert_awaited_once()
