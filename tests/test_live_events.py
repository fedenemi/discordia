"""Live cues carry routing only, are dropped when stale and never require a queue."""

import json
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import pytest

from app.modules.identity.sessions.publisher import SessionRevocationPublication
from app.modules.live.events import (
    LIVE_DISPATCH_EVENT,
    blocks_changed,
    platform_status_changed,
    profile_updated,
    staff_accounts_changed,
)
from app.modules.live.publisher import (
    MAX_ATTEMPTS,
    LiveDispatchPublisherWorker,
    serialize_live_event,
)


def transaction(row, attempt=1):
    publication = SessionRevocationPublication(
        event_id=row.id,
        user_id=row.user_id,
        created_at=datetime.now(UTC),
        payload=row.payload,
        attempt_count=attempt - 1,
    )
    return SimpleNamespace(
        publication=publication,
        begin_attempt=Mock(return_value=attempt),
        mark_published=AsyncMock(),
        reschedule=AsyncMock(),
        discard=AsyncMock(),
    )


def worker(publisher):
    return LiveDispatchPublisherWorker(
        repository=AsyncMock(), event_publisher=publisher, batch_size=10, poll_interval_seconds=30
    )


def test_profile_cue_names_the_account_and_nothing_about_it():
    user_id = uuid4()
    row = profile_updated(user_id)
    assert row.event_type == LIVE_DISPATCH_EVENT
    assert row.payload == {
        "audience": {"kind": "everyone"},
        "event": "user.profile.updated",
        "data": {"user_id": str(user_id)},
    }


def test_block_cue_reaches_only_the_blocker():
    blocker = uuid4()
    assert blocks_changed(blocker).payload == {
        "audience": {"kind": "users", "user_ids": [str(blocker)]},
        "event": "user.blocks.changed",
        "data": {},
    }


def test_platform_status_cue_does_not_disclose_the_staff_actor():
    row = platform_status_changed(uuid4())
    assert row.payload == {
        "audience": {"kind": "everyone"},
        "event": "platform.status.changed",
        "data": {},
    }


def test_account_cue_reaches_staff_only_and_names_just_the_account():
    actor, target = uuid4(), uuid4()
    row = staff_accounts_changed(actor, target)
    assert row.user_id == actor
    assert row.payload == {
        "audience": {"kind": "staff"},
        "event": "staff.accounts.changed",
        "data": {"user_id": str(target)},
    }


async def test_confirmed_cue_uses_the_shared_envelope_without_mandatory_routing():
    tx = transaction(profile_updated(uuid4()))
    publisher = AsyncMock()
    await worker(publisher)._process(tx)
    event = publisher.publish.await_args.args[0]
    assert event.mandatory is False
    assert event.event_type == LIVE_DISPATCH_EVENT
    assert json.loads(event.body) == {
        "id": str(tx.publication.event_id),
        "type": LIVE_DISPATCH_EVENT,
        "occurred_at": tx.publication.created_at.isoformat(),
        "payload": tx.publication.payload,
    }
    tx.mark_published.assert_awaited_once()


async def test_broker_failure_retries_briefly_then_drops_the_stale_cue():
    publisher = AsyncMock()
    publisher.publish.side_effect = RuntimeError("test-only")
    first = transaction(blocks_changed(uuid4()))
    await worker(publisher)._process(first)
    first.reschedule.assert_awaited_once_with(timedelta(seconds=1), "rabbitmq_unavailable")
    first.discard.assert_not_awaited()

    last = transaction(blocks_changed(uuid4()), attempt=MAX_ATTEMPTS)
    await worker(publisher)._process(last)
    last.discard.assert_awaited_once()
    last.reschedule.assert_not_awaited()


@pytest.mark.parametrize(
    "payload",
    [
        {"audience": {"kind": "server_members"}, "event": "x.y", "data": {}},
        {"audience": {"kind": "users", "user_ids": []}, "event": "x.y", "data": {}},
        {"audience": {"kind": "users", "user_ids": ["not-a-uuid"]}, "event": "x.y", "data": {}},
        {"audience": {"kind": "everyone"}, "event": "", "data": {}},
        {"audience": {"kind": "everyone"}, "event": "x.y", "data": None},
        {"audience": {"kind": "everyone"}, "event": "x.y"},
    ],
)
async def test_invalid_row_is_discarded_without_reaching_the_broker(payload):
    row = profile_updated(uuid4())
    row.payload = payload
    tx = transaction(row)
    publisher = AsyncMock()
    await worker(publisher)._process(tx)
    tx.discard.assert_awaited_once()
    publisher.publish.assert_not_awaited()


def test_audience_is_rebuilt_so_extra_routing_fields_cannot_leak():
    row = profile_updated(uuid4())
    row.payload = {
        "audience": {"kind": "everyone", "permission": "manage_roles"},
        "event": "user.profile.updated",
        "data": {},
    }
    body = json.loads(serialize_live_event(transaction(row).publication).body)
    assert body["payload"]["audience"] == {"kind": "everyone"}
