"""Verify the administrative server deletion HTTP contract."""

from datetime import UTC, datetime
from unittest.mock import ANY, AsyncMock, patch
from uuid import uuid4

import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from app.core.factory import create_app
from app.db.session import get_session
from app.modules.community.server_deletion_schemas import ServerDeletionResponse


@pytest_asyncio.fixture
async def client() -> AsyncClient:
    app = create_app()

    async def fake_session():
        yield AsyncMock()

    app.dependency_overrides[get_session] = fake_session
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as http:
        yield http


def _response(server_id):
    return ServerDeletionResponse(
        server_id=server_id,
        deletion_event_id=uuid4(),
        access_version=2,
        status="pending",
        requested_at=datetime(2026, 10, 11, 15, tzinfo=UTC),
        completed_at=None,
    )


@patch("app.modules.community.server_deletion_router.delete_server", new_callable=AsyncMock)
async def test_staff_can_confirm_server_deletion(service: AsyncMock, client: AsyncClient) -> None:
    server_id, actor_id = uuid4(), uuid4()
    service.return_value = _response(server_id)

    response = await client.request(
        "DELETE",
        f"/api/v1/servers/{server_id}",
        json={"confirm_server_name": " Study group "},
        headers={"X-Discordia-User-Id": str(actor_id), "X-Discordia-Is-Staff": "true"},
    )

    assert response.status_code == 202
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == service.return_value.model_dump(mode="json")
    service.assert_awaited_once_with(ANY, ANY, server_id, "Study group")
    assert service.await_args.args[1].user_id == actor_id


async def test_invalid_staff_header_is_uncacheable(client: AsyncClient) -> None:
    response = await client.request(
        "DELETE",
        f"/api/v1/servers/{uuid4()}",
        json={"confirm_server_name": "Study group"},
        headers={"X-Discordia-User-Id": str(uuid4())},
    )

    assert response.status_code == 401
    assert response.headers["cache-control"] == "no-store"


async def test_openapi_documents_terminal_staff_deletion(client: AsyncClient) -> None:
    schema = (await client.get("/openapi.json")).json()
    operation = schema["paths"]["/api/v1/servers/{server_id}"]["delete"]

    assert "X-Discordia-Is-Staff" in {item["name"] for item in operation["parameters"]}
    assert {"202", "401", "403", "404", "409", "422"} <= set(operation["responses"])
