"""Unit checks for recording and publishing client-facing live events."""

import json
from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

from app.core.config import RabbitMqSettings
from app.integrations.rabbitmq import RabbitMqCommunityTransport
from app.modules.community.community_events import (
    LIVE_DISPATCH_EVENT,
    MEMBERSHIP_EVENT,
    CommunityOutboxPublisherWorker,
)
from app.modules.community.live_events import (
    MAX_LIVE_DATA_BYTES,
    SERVER_MEMBERS,
    record_live_event,
    server_permission_audience,
)


def _server():
    return SimpleNamespace(id=uuid4(), access_version=7, live_seq=41)


def test_record_advances_the_sequence_and_stores_the_exact_client_payload():
    session, server = Mock(), _server()
    record_live_event(session, server, SERVER_MEMBERS, "server.role.created", {"role": {"a": 1}})
    row = session.add.call_args.args[0]
    assert server.live_seq == 42
    assert (row.server_id, row.event_type, row.access_version) == (
        server.id,
        LIVE_DISPATCH_EVENT,
        7,
    )
    assert row.payload == {
        "audience": {"kind": "server_members"},
        "event": "server.role.created",
        "server_id": str(server.id),
        "seq": "42",
        "data": {"role": {"a": 1}},
    }


def test_oversized_data_becomes_a_resync_instead_of_a_truncated_object():
    session, server = Mock(), _server()
    audience = server_permission_audience("ban_members")
    record_live_event(
        session, server, audience, "server.ban.created", {"x": "y" * MAX_LIVE_DATA_BYTES}
    )
    payload = session.add.call_args.args[0].payload
    assert payload["data"] is None and payload["seq"] == "42"
    assert payload["audience"] == {"kind": "server_permission", "permission": "ban_members"}


async def test_worker_publishes_live_rows_with_the_shared_envelope():
    created_at = datetime(2026, 11, 16, 12, tzinfo=UTC)
    payload = {"audience": {"kind": "server_members"}, "event": "e", "seq": "2", "data": None}
    row = SimpleNamespace(
        id=uuid4(),
        event_type=LIVE_DISPATCH_EVENT,
        created_at=created_at,
        payload=payload,
        attempt_count=0,
        available_at=created_at,
        published_at=None,
        last_error_code=None,
    )

    class Session:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *_):
            return None

        def begin(self):
            return self

        async def scalar(self, statement):
            assert any(
                isinstance(value, (list, tuple)) and LIVE_DISPATCH_EVENT in value
                for value in statement.compile().params.values()
            )
            return row

    publisher = AsyncMock()
    assert await CommunityOutboxPublisherWorker(Session, publisher, 1).run_once()
    assert json.loads(publisher.publish.call_args.args[3]) == {
        "id": str(row.id),
        "type": LIVE_DISPATCH_EVENT,
        "occurred_at": "2026-11-16T12:00:00Z",
        "payload": payload,
    }
    assert row.published_at is not None


async def test_only_live_events_may_be_unroutable():
    adapter = RabbitMqCommunityTransport(
        RabbitMqSettings(host="test-only", user="test-only", password="test-only"), Mock()
    )
    adapter._exchange = AsyncMock()
    adapter._exchange.publish.return_value = True
    now = datetime.now(UTC)
    await adapter.publish(uuid4(), now, LIVE_DISPATCH_EVENT, b"{}")
    await adapter.publish(uuid4(), now, MEMBERSHIP_EVENT, b"{}")
    live, business = adapter._exchange.publish.call_args_list
    assert live.kwargs["mandatory"] is False
    assert business.kwargs["mandatory"] is True
