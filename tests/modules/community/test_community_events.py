"""Checks for the durable deletion publication and receipt boundaries."""

import json
from datetime import UTC, datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest

from app.modules.community.community_events import (
    HISTORY_ACK,
    SERVER_HISTORY_ACK,
    SERVER_STATE_ACK,
    STATE_ACK,
    CommunityOutboxPublisherWorker,
    DeletionAcknowledgementHandler,
)
from app.modules.community.repository import record_purge_acknowledgement


class FakeSession:
    def __init__(self, row=None) -> None:
        self.row = row

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_):
        return None

    def begin(self):
        return self

    async def scalar(self, _statement):
        return self.row


async def test_settings_event_uses_envelope_only_time_and_retries_identical_content():
    event_id, server_id = uuid4(), uuid4()
    changed_at = datetime(2026, 10, 20, 1, tzinfo=timezone(timedelta(hours=-3)))
    payload = {"server_id": str(server_id), "settings_version": "9007199254740993"}
    row = SimpleNamespace(
        id=event_id,
        event_type="servers.settings_changed.v1",
        created_at=changed_at,
        payload=payload.copy(),
        attempt_count=0,
        available_at=changed_at,
        published_at=None,
        last_error_code=None,
    )

    class SelectingSession(FakeSession):
        async def scalar(self, statement):
            assert any(
                isinstance(value, (list, tuple)) and row.event_type in value
                for value in statement.compile().params.values()
            )
            return self.row

    publisher = AsyncMock()
    publisher.publish.side_effect = [RuntimeError("test-only broker failure"), None]
    worker = CommunityOutboxPublisherWorker(lambda: SelectingSession(row), publisher, 1)
    assert await worker.run_once()
    assert row.published_at is None
    assert row.last_error_code == "rabbitmq_unavailable"
    assert await worker.run_once()
    first, second = publisher.publish.call_args_list
    assert first.args == second.args
    assert json.loads(first.args[3]) == {
        "id": str(event_id),
        "type": row.event_type,
        "occurred_at": "2026-10-20T04:00:00Z",
        "payload": payload,
    }
    assert row.payload == payload
    assert row.attempt_count == 2
    assert row.published_at is not None


async def test_minimal_role_invalidation_is_selected_and_retries_identical_wire_content():
    """The role producer needs no mute recipient or effective deadline to publish."""
    event_id, server_id, actor_id = (uuid4() for _ in range(3))
    changed_at = datetime(2026, 10, 6, 18, 30, tzinfo=timezone(timedelta(hours=-3)))
    payload = {
        "server_id": str(server_id),
        "access_version": 12,
        "actor_id": str(actor_id),
        "changed_at": changed_at.isoformat(),
    }
    row = SimpleNamespace(
        id=event_id,
        server_id=server_id,
        access_version=12,
        event_type="servers.permissions_changed.v1",
        created_at=changed_at,
        payload=dict(payload),
        attempt_count=0,
        available_at=changed_at,
        published_at=None,
        last_error_code=None,
    )

    class SelectingSession(FakeSession):
        async def scalar(self, statement):
            parameters = statement.compile().params.values()
            assert any(
                isinstance(value, (list, tuple)) and row.event_type in value for value in parameters
            ), "The existing worker must select permissions_changed rows"
            return self.row

    publisher = AsyncMock()
    publisher.publish.side_effect = [RuntimeError("test-only broker unavailable"), None]
    worker = CommunityOutboxPublisherWorker(lambda: SelectingSession(row), publisher, 1)
    assert await worker.run_once() is True
    assert row.published_at is None and row.last_error_code == "rabbitmq_unavailable"
    assert row.payload == payload and row.id == event_id and row.attempt_count == 1
    assert await worker.run_once() is True
    assert row.published_at is not None and row.attempt_count == 2
    first, second = publisher.publish.call_args_list
    assert first.args == second.args
    assert first.args[:3] == (event_id, changed_at, "servers.permissions_changed.v1")
    assert json.loads(first.args[3]) == {
        "id": str(event_id),
        "type": "servers.permissions_changed.v1",
        "occurred_at": "2026-10-06T21:30:00Z",
        "payload": payload | {"changed_at": "2026-10-06T21:30:00Z"},
    }
    assert row.payload == payload


async def test_outbox_keeps_same_event_for_retry_after_broker_failure() -> None:
    event_id = uuid4()
    row = SimpleNamespace(
        id=event_id,
        event_type="servers.channel_deleted.v1",
        created_at=datetime.now(UTC),
        payload={"channel_id": str(uuid4()), "requested_at": datetime.now(UTC).isoformat()},
        attempt_count=0,
        available_at=datetime.now(UTC),
        published_at=None,
        last_error_code=None,
    )
    publisher = AsyncMock()
    publisher.publish.side_effect = [RuntimeError("broker unavailable"), None]
    worker = CommunityOutboxPublisherWorker(lambda: FakeSession(row), publisher, 1)

    assert await worker.run_once() is True
    assert row.published_at is None
    assert row.last_error_code == "rabbitmq_unavailable"
    assert row.attempt_count == 1

    assert await worker.run_once() is True
    assert row.published_at is not None
    assert row.attempt_count == 2
    assert [call.args[0] for call in publisher.publish.call_args_list] == [event_id, event_id]
    first_body = json.loads(publisher.publish.call_args_list[0].args[3])
    assert first_body["id"] == str(event_id)
    assert first_body["type"] == "servers.channel_deleted.v1"
    assert first_body["occurred_at"].endswith("Z")
    assert first_body["payload"]["requested_at"].endswith("Z")


async def test_membership_event_uses_existing_notification_contract_and_routing_key() -> None:
    event_id, server_id, user_id, membership_id = (uuid4() for _ in range(4))
    changed_at = datetime.now(UTC)
    row = SimpleNamespace(
        id=event_id,
        event_type="servers.membership_changed.v1",
        created_at=changed_at,
        payload={
            "server_id": str(server_id),
            "user_id": str(user_id),
            "membership_id": str(membership_id),
            "present": True,
            "access_version": 2,
            "actor_id": str(user_id),
            "changed_at": changed_at.isoformat(),
        },
        attempt_count=0,
        available_at=changed_at,
        published_at=None,
        last_error_code=None,
    )
    publisher = AsyncMock()
    worker = CommunityOutboxPublisherWorker(lambda: FakeSession(row), publisher, 1)

    assert await worker.run_once() is True
    assert publisher.publish.call_args.args[2] == "servers.membership_changed.v1"
    body = json.loads(publisher.publish.call_args.args[3])
    assert body["id"] == str(event_id)
    assert body["type"] == "servers.membership_changed.v1"
    assert body["payload"]["changed_at"].endswith("Z")
    assert body["payload"]["membership_id"] == str(membership_id)


async def test_access_change_event_is_published_for_session_invalidation() -> None:
    event_id, server_id, actor_id = (uuid4() for _ in range(3))
    acted_at = datetime.now(UTC)
    row = SimpleNamespace(
        id=event_id,
        event_type="servers.access_changed.v1",
        created_at=acted_at,
        payload={
            "server_id": str(server_id),
            "access_version": 8,
            "suspended": True,
            "actor_user_id": str(actor_id),
            "acted_at": acted_at.isoformat(),
        },
        attempt_count=0,
        available_at=acted_at,
        published_at=None,
        last_error_code=None,
    )
    publisher = AsyncMock()
    worker = CommunityOutboxPublisherWorker(lambda: FakeSession(row), publisher, 1)

    assert await worker.run_once() is True
    assert publisher.publish.call_args.args[2] == "servers.access_changed.v1"
    body = json.loads(publisher.publish.call_args.args[3])
    assert body["type"] == "servers.access_changed.v1"
    assert body["payload"] == {
        "server_id": str(server_id),
        "access_version": 8,
        "suspended": True,
        "actor_user_id": str(actor_id),
        "acted_at": acted_at.isoformat().replace("+00:00", "Z"),
    }


async def test_server_deletion_event_uses_the_canonical_consumer_contract() -> None:
    event_id, server_id, actor_id = (uuid4() for _ in range(3))
    requested_at = datetime.now(UTC)
    row = SimpleNamespace(
        id=event_id,
        event_type="servers.server_deleted.v1",
        created_at=requested_at,
        payload={
            "server_id": str(server_id),
            "access_version": 9,
            "requested_by_user_id": str(actor_id),
            "requested_at": requested_at.isoformat(),
        },
        attempt_count=0,
        available_at=requested_at,
        published_at=None,
        last_error_code=None,
    )
    publisher = AsyncMock()

    assert await CommunityOutboxPublisherWorker(lambda: FakeSession(row), publisher, 1).run_once()

    body = json.loads(publisher.publish.call_args.args[3])
    assert publisher.publish.call_args.args[:3] == (
        event_id,
        requested_at,
        "servers.server_deleted.v1",
    )
    assert body == {
        "id": str(event_id),
        "type": "servers.server_deleted.v1",
        "occurred_at": requested_at.isoformat().replace("+00:00", "Z"),
        "payload": {
            "server_id": str(server_id),
            "access_version": 9,
            "requested_by_user_id": str(actor_id),
            "requested_at": requested_at.isoformat().replace("+00:00", "Z"),
        },
    }


async def test_permissions_event_keeps_invalidation_payload_and_stable_identity() -> None:
    event_id, server_id, user_id, membership_id, actor_id = (uuid4() for _ in range(5))
    changed_at = datetime.now(UTC)
    effective_until = changed_at.replace(microsecond=0)
    row = SimpleNamespace(
        id=event_id,
        event_type="servers.permissions_changed.v1",
        created_at=changed_at,
        payload={
            "server_id": str(server_id),
            "user_id": str(user_id),
            "membership_id": str(membership_id),
            "access_version": 4,
            "permissions": ["send_messages", "speak"],
            "restricted": True,
            "effective_until": effective_until.isoformat(),
            "actor_id": str(actor_id),
            "changed_at": changed_at.isoformat(),
        },
        access_version=4,
        attempt_count=0,
        available_at=changed_at,
        published_at=None,
        last_error_code=None,
    )
    publisher = AsyncMock()
    worker = CommunityOutboxPublisherWorker(lambda: FakeSession(row), publisher, 1)

    assert await worker.run_once() is True
    assert publisher.publish.call_args.args[0] == event_id
    assert publisher.publish.call_args.args[2] == "servers.permissions_changed.v1"
    body = json.loads(publisher.publish.call_args.args[3])
    assert body["id"] == str(event_id)
    assert body["type"] == "servers.permissions_changed.v1"
    assert body["occurred_at"].endswith("Z")
    assert body["payload"] == {
        "server_id": str(server_id),
        "user_id": str(user_id),
        "membership_id": str(membership_id),
        "access_version": 4,
        "permissions": ["send_messages", "speak"],
        "restricted": True,
        "effective_until": effective_until.isoformat().replace("+00:00", "Z"),
        "actor_id": str(actor_id),
        "changed_at": changed_at.isoformat().replace("+00:00", "Z"),
    }


@pytest.mark.parametrize(
    ("event_type", "source_field", "owner"),
    [
        (HISTORY_ACK, "deletion_event_id", "communications"),
        (STATE_ACK, "source_event_id", "notifications"),
    ],
)
async def test_receipts_pass_source_identity_to_repository(event_type, source_field, owner) -> None:
    server_id, channel_id, source_id = uuid4(), uuid4(), uuid4()
    body = json.dumps(
        {
            "id": str(uuid4()),
            "type": event_type,
            "occurred_at": datetime.now(UTC).isoformat(),
            "payload": {
                "server_id": str(server_id),
                "channel_id": str(channel_id),
                source_field: str(source_id),
                "purged_at" if owner == "communications" else "completed_at": (
                    datetime.now(UTC).isoformat()
                ),
            },
        }
    ).encode()
    session = FakeSession()
    handler = DeletionAcknowledgementHandler(lambda: session)
    with patch(
        "app.modules.community.community_events.record_purge_acknowledgement",
        new_callable=AsyncMock,
    ) as record:
        await handler.handle(event_type, body)
    record.assert_awaited_once_with(session, channel_id, server_id, source_id, owner)


async def test_wrong_receipt_type_cannot_update_tombstone() -> None:
    handler = DeletionAcknowledgementHandler(lambda: FakeSession())
    with pytest.raises(ValueError):
        await handler.handle("unexpected.event.v1", b"{}")
    with pytest.raises(ValueError):
        await handler.handle(HISTORY_ACK, b'{"type":"notifications.channel_state_deleted.v1"}')


@pytest.mark.parametrize(
    ("event_type", "source_field", "owner", "time_field"),
    [
        (SERVER_HISTORY_ACK, "deletion_event_id", "communications", "purged_at"),
        (SERVER_STATE_ACK, "source_event_id", "notifications", "completed_at"),
    ],
)
async def test_server_receipts_pass_the_source_event_to_terminal_state(
    event_type, source_field, owner, time_field
) -> None:
    server_id, source_id = uuid4(), uuid4()
    body = json.dumps(
        {
            "id": str(uuid4()),
            "type": event_type,
            "occurred_at": datetime.now(UTC).isoformat(),
            "payload": {
                "server_id": str(server_id),
                source_field: str(source_id),
                time_field: datetime.now(UTC).isoformat(),
            },
        }
    ).encode()
    session = FakeSession()
    handler = DeletionAcknowledgementHandler(lambda: session)
    with patch(
        "app.modules.community.community_events.record_server_purge_acknowledgement",
        new_callable=AsyncMock,
    ) as record:
        await handler.handle(event_type, body)
    record.assert_awaited_once_with(session, server_id, source_id, owner)


async def test_receipt_requires_original_event_and_preserves_first_completion() -> None:
    channel_id, server_id, source_id = uuid4(), uuid4(), uuid4()
    tombstone = SimpleNamespace(
        channel_id=channel_id,
        server_id=server_id,
        messages_purged_at=None,
        notifications_purged_at=None,
    )
    source = SimpleNamespace(
        id=source_id,
        server_id=server_id,
        event_type="servers.channel_deleted.v1",
        payload={"channel_id": str(channel_id)},
    )
    session = SimpleNamespace(
        scalar=AsyncMock(return_value=tombstone),
        get=AsyncMock(
            side_effect=lambda _model, event_id: source if event_id == source_id else None
        ),
        flush=AsyncMock(),
    )

    with pytest.raises(ValueError):
        await record_purge_acknowledgement(
            session, channel_id, server_id, uuid4(), "communications"
        )
    assert tombstone.messages_purged_at is None

    await record_purge_acknowledgement(session, channel_id, server_id, source_id, "communications")
    first_completion = tombstone.messages_purged_at
    await record_purge_acknowledgement(session, channel_id, server_id, source_id, "communications")
    assert tombstone.messages_purged_at == first_completion
    await record_purge_acknowledgement(session, channel_id, server_id, source_id, "notifications")
    assert tombstone.notifications_purged_at is not None
