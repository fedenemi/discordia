"""Verify the strict Communications-to-Servers moderation audit event contract."""

import json
from datetime import UTC, datetime
from unittest.mock import AsyncMock, patch
from uuid import UUID, uuid4

import pytest
from pydantic import ValidationError

from app.modules.community.community_events import (
    MODERATOR_MESSAGE_DELETED,
    InboundCommunityEventHandler,
)


class FakeSession:
    async def __aenter__(self):
        return self

    async def __aexit__(self, *_):
        return None

    def begin(self):
        return self


def _event(**payload_changes):
    occurred_at = datetime(2026, 10, 31, 12, tzinfo=UTC)
    payload = {
        "server_id": str(uuid4()),
        "channel_id": str(uuid4()),
        "message_id": str(uuid4()),
        "actor_user_id": str(uuid4()),
        "target_user_id": str(uuid4()),
        "deleted_at": occurred_at.isoformat(),
    } | payload_changes
    return {
        "id": str(uuid4()),
        "type": MODERATOR_MESSAGE_DELETED,
        "occurred_at": occurred_at.isoformat(),
        "payload": payload,
    }


async def test_valid_event_passes_only_content_free_stable_references() -> None:
    event = _event()
    handler = InboundCommunityEventHandler(lambda: FakeSession())

    with patch(
        "app.modules.community.community_events.record_moderator_message_deletion",
        new_callable=AsyncMock,
    ) as record:
        await handler.handle(MODERATOR_MESSAGE_DELETED, json.dumps(event).encode())

    payload = event["payload"]
    record.assert_awaited_once()
    assert record.await_args.kwargs == {
        "source_event_id": UUID(event["id"]),
        "server_id": UUID(payload["server_id"]),
        "channel_id": UUID(payload["channel_id"]),
        "message_id": UUID(payload["message_id"]),
        "actor_user_id": UUID(payload["actor_user_id"]),
        "target_user_id": UUID(payload["target_user_id"]),
        "occurred_at": datetime.fromisoformat(payload["deleted_at"]),
    }


@pytest.mark.parametrize(
    "change",
    [
        {"content": "must never cross the boundary"},
        {"profile_name": "private"},
        {"actor_user_id": "invalid"},
    ],
)
async def test_extra_or_malformed_payload_is_rejected(change) -> None:
    handler = InboundCommunityEventHandler(lambda: FakeSession())

    with pytest.raises(ValidationError):
        await handler.handle(
            MODERATOR_MESSAGE_DELETED,
            json.dumps(_event(**change)).encode(),
        )


async def test_envelope_and_deletion_time_must_match() -> None:
    event = _event(deleted_at=datetime(2026, 10, 31, 12, 1, tzinfo=UTC).isoformat())

    with pytest.raises(ValueError, match="time"):
        await InboundCommunityEventHandler(lambda: FakeSession()).handle(
            MODERATOR_MESSAGE_DELETED,
            json.dumps(event).encode(),
        )


async def test_neighboring_or_wrong_event_type_is_rejected() -> None:
    event = _event()
    event["type"] = "communications.message_deleted_by_moderator.v2"
    handler = InboundCommunityEventHandler(lambda: FakeSession())

    with pytest.raises(ValidationError):
        await handler.handle(MODERATOR_MESSAGE_DELETED, json.dumps(event).encode())
    with pytest.raises(ValueError):
        await handler.handle("communications.message_deleted.v1", b"{}")
