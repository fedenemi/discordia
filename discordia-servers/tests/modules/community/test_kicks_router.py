"""Check trusted actor routing and private kick responses without a request body."""

from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from app.core.factory import create_app
from app.db.session import get_session
from app.modules.community.moderation import (
    ModerationPermissionDeniedError,
    ModerationUnavailableError,
)

SERVER, ACTOR, MEMBER = uuid4(), uuid4(), uuid4()
PATH = f"/api/v1/servers/{SERVER}/members/{MEMBER}"
IDENTITY = {"X-Discordia-User-Id": str(ACTOR)}


@pytest_asyncio.fixture
async def client():
    app = create_app()

    async def session():
        yield AsyncMock()

    app.dependency_overrides[get_session] = session
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as value:
        yield value


async def test_delete_passes_only_gateway_actor_and_exact_membership(client):
    with patch(
        "app.modules.community.moderation.ModerationService.kick_member", new_callable=AsyncMock
    ) as kick:
        response = await client.delete(PATH, headers=IDENTITY)
    assert response.status_code == 204 and response.content == b""
    assert response.headers["Cache-Control"] == "no-store"
    kick.assert_awaited_once_with(SERVER, ACTOR, MEMBER)


@pytest.mark.parametrize(
    "error,status,detail",
    [
        (ModerationPermissionDeniedError(), 403, "Missing required permission"),
        (ModerationUnavailableError(), 404, "Server member unavailable"),
    ],
)
async def test_safe_errors_remain_noncacheable(client, error, status, detail):
    with patch(
        "app.modules.community.moderation.ModerationService.kick_member",
        new_callable=AsyncMock,
        side_effect=error,
    ):
        response = await client.delete(PATH, headers=IDENTITY)
    assert response.status_code == status
    assert response.headers["Cache-Control"] == "no-store"
    assert response.json() == {"detail": detail}


@pytest.mark.parametrize("identity", [{}, {"X-Discordia-User-Id": "invalid"}])
async def test_missing_or_invalid_identity_never_dispatches(client, identity):
    with patch(
        "app.modules.community.moderation.ModerationService.kick_member", new_callable=AsyncMock
    ) as kick:
        response = await client.delete(PATH, headers=identity)
    assert response.status_code in {401, 422}
    assert response.headers["Cache-Control"] == "no-store"
    kick.assert_not_awaited()


@pytest.mark.parametrize(
    "path",
    [f"/api/v1/servers/invalid/members/{MEMBER}", f"/api/v1/servers/{SERVER}/members/invalid"],
)
async def test_malformed_path_is_noncacheable(client, path):
    response = await client.delete(path, headers=IDENTITY)
    assert response.status_code == 422 and response.headers["Cache-Control"] == "no-store"
