"""HTTP contract tests for the protected moderation audit catalog."""

from datetime import UTC, datetime
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from app.core.factory import create_app
from app.db.session import get_session
from app.modules.community.moderation_audit import (
    InvalidModerationAuditCursorError,
    ModerationAuditEntryDetails,
    ModerationAuditPermissionDeniedError,
    ModerationAuditUnavailableError,
    encode_moderation_audit_cursor,
)

SERVER_ID, ACTOR_ID = uuid4(), uuid4()
ENTRY = ModerationAuditEntryDetails(
    id=uuid4(),
    action="message_deleted_by_moderator",
    actor_user_id=ACTOR_ID,
    target_user_id=uuid4(),
    occurred_at=datetime(2026, 10, 31, 12, tzinfo=UTC),
    channel_id=uuid4(),
    message_id=uuid4(),
)
PATH = f"/api/v1/servers/{SERVER_ID}/moderation/audit"
IDENTITY = {"X-Discordia-User-Id": str(ACTOR_ID)}


@pytest_asyncio.fixture
async def client():
    application = create_app()

    async def session():
        yield AsyncMock()

    application.dependency_overrides[get_session] = session
    async with AsyncClient(
        transport=ASGITransport(app=application), base_url="http://test"
    ) as http:
        yield http


async def test_list_returns_exact_non_cacheable_public_shape(client) -> None:
    cursor = encode_moderation_audit_cursor(ENTRY.id)
    with patch(
        "app.modules.community.moderation_audit.ModerationAuditService.list_entries",
        new_callable=AsyncMock,
        return_value=([ENTRY], cursor),
    ) as listing:
        response = await client.get(PATH, headers=IDENTITY, params={"limit": 1})

    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "no-store"
    assert response.json() == {
        "server_id": str(SERVER_ID),
        "entries": [
            {
                "id": str(ENTRY.id),
                "action": ENTRY.action,
                "actor_user_id": str(ENTRY.actor_user_id),
                "target_user_id": str(ENTRY.target_user_id),
                "occurred_at": "2026-10-31T12:00:00Z",
                "channel_id": str(ENTRY.channel_id),
                "message_id": str(ENTRY.message_id),
            }
        ],
        "next_cursor": cursor,
    }
    listing.assert_awaited_once_with(SERVER_ID, ACTOR_ID, limit=1, cursor=None)


@pytest.mark.parametrize(
    ("error", "status", "detail"),
    [
        (ModerationAuditPermissionDeniedError(), 403, "Missing required permission"),
        (ModerationAuditUnavailableError(), 404, "Moderation audit unavailable"),
        (InvalidModerationAuditCursorError(), 422, "Invalid moderation audit cursor"),
    ],
)
async def test_expected_failures_are_safe_and_non_cacheable(client, error, status, detail) -> None:
    with patch(
        "app.modules.community.moderation_audit.ModerationAuditService.list_entries",
        new_callable=AsyncMock,
        side_effect=error,
    ):
        response = await client.get(PATH, headers=IDENTITY)

    assert response.status_code == status
    assert response.json() == {"detail": detail}
    assert response.headers["Cache-Control"] == "no-store"


@pytest.mark.parametrize(
    "params",
    [
        {"limit": 0},
        {"limit": 101},
        {"limit": "invalid"},
        {"cursor": "invalid"},
        {"unknown": "field"},
    ],
)
async def test_invalid_query_never_enters_policy(client, params) -> None:
    with patch(
        "app.modules.community.moderation_audit.ModerationAuditService.list_entries"
    ) as listing:
        response = await client.get(PATH, headers=IDENTITY, params=params)

    assert response.status_code == 422
    assert response.headers["Cache-Control"] == "no-store"
    listing.assert_not_called()


async def test_openapi_exposes_only_the_approved_entry_fields(client) -> None:
    document = (await client.get("/openapi.json")).json()
    operation = document["paths"]["/api/v1/servers/{server_id}/moderation/audit"]["get"]
    schema = document["components"]["schemas"]["ModerationAuditEntryResponse"]

    assert {"200", "403", "404", "422"} <= set(operation["responses"])
    assert schema["additionalProperties"] is False
    assert set(schema["properties"]) == {
        "id",
        "action",
        "actor_user_id",
        "target_user_id",
        "occurred_at",
        "channel_id",
        "message_id",
    }
