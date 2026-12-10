"""Check self-membership transport, trusted identity and private error responses."""

from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from app.core.factory import create_app
from app.db.session import get_session
from app.modules.community.memberships import (
    CurrentMembership,
    MembershipNotFoundError,
    OwnerCannotLeaveError,
)

SERVER, USER, MEMBERSHIP = uuid4(), uuid4(), uuid4()
BASE = f"/api/v1/servers/{SERVER}/membership"
IDENTITY = {"X-Discordia-User-Id": str(USER)}


@pytest_asyncio.fixture
async def client():
    app = create_app()

    async def session():
        yield AsyncMock()

    app.dependency_overrides[get_session] = session
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as value:
        yield value


async def test_current_membership_returns_only_the_trusted_actors_snapshot(client):
    with patch(
        "app.modules.community.memberships.MembershipService.current",
        new_callable=AsyncMock,
        return_value=CurrentMembership(SERVER, MEMBERSHIP, False),
    ) as current:
        response = await client.get(BASE, headers=IDENTITY)
    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "no-store"
    assert response.json() == {
        "server_id": str(SERVER),
        "membership_id": str(MEMBERSHIP),
        "is_owner": False,
    }
    current.assert_awaited_once_with(SERVER, USER)


async def test_departure_uses_actor_and_exact_target_without_a_body(client):
    with patch(
        "app.modules.community.memberships.MembershipService.leave", new_callable=AsyncMock
    ) as leave:
        response = await client.delete(f"{BASE}/{MEMBERSHIP}", headers=IDENTITY)
    assert response.status_code == 204 and response.content == b""
    assert response.headers["Cache-Control"] == "no-store"
    leave.assert_awaited_once_with(SERVER, USER, MEMBERSHIP)


@pytest.mark.parametrize(
    "method,path,operation,error,status,detail",
    [
        ("GET", BASE, "current", MembershipNotFoundError, 404, "Membership not found"),
        (
            "DELETE",
            f"{BASE}/{MEMBERSHIP}",
            "leave",
            OwnerCannotLeaveError,
            409,
            "Transfer ownership or delete the server before leaving",
        ),
    ],
)
async def test_expected_errors_are_safe_and_not_cached(
    client, method, path, operation, error, status, detail
):
    with patch(
        f"app.modules.community.memberships.MembershipService.{operation}",
        new_callable=AsyncMock,
        side_effect=error,
    ):
        response = await client.request(method, path, headers=IDENTITY)
    assert response.status_code == status
    assert response.headers["Cache-Control"] == "no-store"
    assert response.json() == {"detail": detail}


@pytest.mark.parametrize("method,suffix", [("GET", ""), ("DELETE", f"/{MEMBERSHIP}")])
@pytest.mark.parametrize("identity", [{}, {"X-Discordia-User-Id": "not-a-uuid"}])
async def test_missing_or_invalid_identity_cannot_reach_departure(client, method, suffix, identity):
    with patch(
        "app.modules.community.memberships.MembershipService.leave", new_callable=AsyncMock
    ) as leave:
        response = await client.request(method, BASE + suffix, headers=identity)
    assert response.status_code in {401, 422}
    assert response.headers["Cache-Control"] == "no-store"
    leave.assert_not_awaited()


@pytest.mark.parametrize(
    "method,path",
    [
        ("GET", "/api/v1/servers/invalid/membership"),
        ("DELETE", f"{BASE}/invalid"),
    ],
)
async def test_malformed_target_errors_are_not_cached(client, method, path):
    result = await client.request(method, path, headers=IDENTITY)
    assert result.status_code == 422
    assert result.headers["Cache-Control"] == "no-store"
