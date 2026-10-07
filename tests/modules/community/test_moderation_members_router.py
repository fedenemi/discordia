"""HTTP contract tests for the bounded member-moderation projection."""

from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from unittest.mock import ANY, AsyncMock, patch
from uuid import UUID, uuid4

import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from app.core.factory import create_app
from app.db.session import get_session
from app.modules.community.moderation import ModerationPermissionDeniedError

NOW = datetime(2026, 10, 6, 12, tzinfo=UTC)


@pytest_asyncio.fixture
async def client() -> AsyncIterator[AsyncClient]:
    """Serve the public router without allowing persistence I/O."""
    application = create_app()

    async def database_session():
        yield AsyncMock()

    application.dependency_overrides[get_session] = database_session
    transport = ASGITransport(app=application)
    async with AsyncClient(transport=transport, base_url="http://test") as async_client:
        yield async_client


def identity(user_id: UUID | None = None) -> dict[str, str]:
    return {"X-Discordia-User-Id": str(user_id or uuid4())}


async def test_returns_one_bounded_non_cacheable_page_without_audit_details(
    client: AsyncClient,
) -> None:
    server_id = uuid4()
    membership_id = uuid4()
    user_id = uuid4()
    requester_id = uuid4()
    mute_id = uuid4()
    cursor = uuid4()
    page = {
        "members": [
            {
                "membership_id": membership_id,
                "user_id": user_id,
                "current_mute": {
                    "id": mute_id,
                    "expires_at": NOW + timedelta(minutes=15),
                },
            }
        ],
        "next_cursor": cursor,
    }
    with patch(
        "app.modules.community.router.list_moderatable_members",
        new_callable=AsyncMock,
        return_value=page,
    ) as list_members:
        response = await client.get(
            f"/api/v1/servers/{server_id}/moderation/members?limit=1",
            headers=identity(requester_id),
        )

    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "no-store"
    payload = response.json()
    assert payload == {
        "members": [
            {
                "membership_id": str(membership_id),
                "user_id": str(user_id),
                "current_mute": {
                    "id": str(mute_id),
                    "expires_at": "2026-10-06T12:15:00Z",
                },
            }
        ],
        "next_cursor": str(cursor),
    }
    assert "created_by_user_id" not in str(payload)
    assert "reason" not in str(payload)
    list_members.assert_awaited_once_with(
        ANY,
        requester_id,
        server_id,
        1,
        None,
    )


async def test_projects_only_an_effective_mute_for_active_revoked_and_expired_rows(
    client: AsyncClient,
) -> None:
    server_id = uuid4()
    memberships = [uuid4(), uuid4(), uuid4()]
    users = [uuid4(), uuid4(), uuid4()]
    page = {
        "members": [
            {
                "membership_id": memberships[0],
                "user_id": users[0],
                "current_mute": {
                    "id": uuid4(),
                    "expires_at": NOW + timedelta(minutes=1),
                },
            },
            {
                "membership_id": memberships[1],
                "user_id": users[1],
                "current_mute": None,
            },
            {
                "membership_id": memberships[2],
                "user_id": users[2],
                "current_mute": None,
            },
        ],
        "next_cursor": None,
    }
    with patch(
        "app.modules.community.router.list_moderatable_members",
        new_callable=AsyncMock,
        return_value=page,
    ):
        response = await client.get(
            f"/api/v1/servers/{server_id}/moderation/members",
            headers=identity(),
        )

    assert response.status_code == 200
    assert [member["current_mute"] is not None for member in response.json()["members"]] == [
        True,
        False,
        False,
    ]


async def test_requires_current_moderation_authority(client: AsyncClient) -> None:
    server_id = uuid4()
    with patch(
        "app.modules.community.router.list_moderatable_members",
        new_callable=AsyncMock,
        side_effect=ModerationPermissionDeniedError(),
    ):
        response = await client.get(
            f"/api/v1/servers/{server_id}/moderation/members",
            headers=identity(),
        )

    assert response.status_code == 403
    assert response.headers["Cache-Control"] == "no-store"
    assert response.json() == {"detail": "Missing required permission"}


async def test_rejects_missing_identity_and_unbounded_pages_before_reading(
    client: AsyncClient,
) -> None:
    server_id = uuid4()
    with patch(
        "app.modules.community.router.list_moderatable_members",
        new_callable=AsyncMock,
    ) as list_members:
        missing = await client.get(f"/api/v1/servers/{server_id}/moderation/members")
        unbounded = await client.get(
            f"/api/v1/servers/{server_id}/moderation/members?limit=101",
            headers=identity(),
        )

    assert missing.status_code == 422
    assert unbounded.status_code == 422
    list_members.assert_not_awaited()
