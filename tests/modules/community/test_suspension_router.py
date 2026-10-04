"""Verify the staff suspension HTTP contract reuses the DIS-241 actor dependency."""

from datetime import UTC, datetime
from unittest.mock import ANY, AsyncMock, patch
from uuid import uuid4

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from app.core.factory import create_app
from app.db.session import get_session
from app.modules.community.administration import StaffRequiredError
from app.modules.community.schemas import ServerSuspensionResponse


@pytest_asyncio.fixture
async def client() -> AsyncClient:
    """Provide an app whose database dependency is unused by patched application services."""
    app = create_app()

    async def fake_session():
        yield AsyncMock()

    app.dependency_overrides[get_session] = fake_session
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as http_client:
        yield http_client


def _response(server_id, *, suspended: bool) -> ServerSuspensionResponse:
    return ServerSuspensionResponse(
        server_id=server_id,
        suspended=suspended,
        access_version=2,
        acted_at=datetime(2026, 10, 3, tzinfo=UTC),
    )


@patch("app.modules.community.router.suspend_server", new_callable=AsyncMock)
async def test_staff_can_suspend_through_the_shared_actor_contract(
    service: AsyncMock, client: AsyncClient
) -> None:
    server_id, actor_id = uuid4(), uuid4()
    service.return_value = _response(server_id, suspended=True)

    response = await client.post(
        f"/api/v1/servers/{server_id}/suspension",
        json={"reason": "  Pending investigation  "},
        headers={"X-Discordia-User-Id": str(actor_id), "X-Discordia-Is-Staff": "true"},
    )

    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == service.return_value.model_dump(mode="json")
    service.assert_awaited_once_with(ANY, ANY, server_id, "Pending investigation")
    assert service.await_args.args[1].user_id == actor_id
    assert service.await_args.args[1].is_staff is True


@patch("app.modules.community.router.reactivate_server", new_callable=AsyncMock)
async def test_staff_can_reactivate_without_a_request_body(
    service: AsyncMock, client: AsyncClient
) -> None:
    server_id = uuid4()
    service.return_value = _response(server_id, suspended=False)

    response = await client.delete(
        f"/api/v1/servers/{server_id}/suspension",
        headers={"X-Discordia-User-Id": str(uuid4()), "X-Discordia-Is-Staff": "true"},
    )

    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.json()["suspended"] is False
    service.assert_awaited_once_with(ANY, ANY, server_id)


@pytest.mark.parametrize("staff", [None, "yes", "True", "true,false"])
async def test_invalid_staff_identity_is_uncacheable_and_never_calls_service(
    client: AsyncClient, staff: str | None
) -> None:
    headers = {"X-Discordia-User-Id": str(uuid4())}
    if staff is not None:
        headers["X-Discordia-Is-Staff"] = staff
    with patch("app.modules.community.router.suspend_server", new_callable=AsyncMock) as service:
        response = await client.post(
            f"/api/v1/servers/{uuid4()}/suspension", json={}, headers=headers
        )

    assert response.status_code == 401
    assert response.headers["cache-control"] == "no-store"
    service.assert_not_awaited()


@patch("app.modules.community.router.suspend_server", new_callable=AsyncMock)
async def test_non_staff_receives_the_shared_staff_error(
    service: AsyncMock, client: AsyncClient
) -> None:
    service.side_effect = StaffRequiredError

    response = await client.post(
        f"/api/v1/servers/{uuid4()}/suspension",
        json={},
        headers={"X-Discordia-User-Id": str(uuid4()), "X-Discordia-Is-Staff": "false"},
    )

    assert response.status_code == 403
    assert response.headers["cache-control"] == "no-store"


async def test_openapi_documents_both_staff_suspension_commands(client: AsyncClient) -> None:
    schema = (await client.get("/openapi.json")).json()
    endpoint = schema["paths"]["/api/v1/servers/{server_id}/suspension"]

    assert {"post", "delete"} <= set(endpoint)
    assert "X-Discordia-Is-Staff" in {
        item["name"] for item in endpoint["post"]["parameters"]
    }
    assert {"200", "401", "403", "404", "422"} <= set(endpoint["post"]["responses"])
