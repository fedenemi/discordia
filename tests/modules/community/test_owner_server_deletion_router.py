"""Verify owner command/recovery HTTP projection and non-disclosing failures."""

from datetime import UTC, datetime
from unittest.mock import ANY, AsyncMock, patch
from uuid import uuid4

import pytest
import pytest_asyncio
from fastapi import HTTPException
from httpx import ASGITransport, AsyncClient

from app.core.factory import create_app
from app.db.session import get_session
from app.modules.community.server_deletion_schemas import OwnerServerDeletionResponse


@pytest_asyncio.fixture
async def client():
    app = create_app()

    async def fake_session():
        yield AsyncMock()

    app.dependency_overrides[get_session] = fake_session
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as http:
        yield http


def operation(server_id):
    return OwnerServerDeletionResponse(
        server_id=server_id,
        deletion_event_id=uuid4(),
        access_version="9007199254740993",
        status="pending",
        requested_at=datetime(2026, 10, 19, tzinfo=UTC),
        completed_at=None,
    )


@patch(
    "app.modules.community.server_deletion_router.delete_server_as_owner", new_callable=AsyncMock
)
async def test_owner_post_uses_only_user_identity_and_normalized_confirmation(service, client):
    server_id, user_id = uuid4(), uuid4()
    service.return_value = operation(server_id)
    response = await client.post(
        f"/api/v1/servers/{server_id}/deletion",
        json={"confirm_server_name": " Study group "},
        headers={"X-Discordia-User-Id": str(user_id)},
    )
    assert response.status_code == 202
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == service.return_value.model_dump(mode="json")
    service.assert_awaited_once_with(ANY, user_id, server_id, "Study group")


@patch("app.modules.community.server_deletion_router.get_server_deletion", new_callable=AsyncMock)
async def test_bodyless_recovery_passes_validated_current_staff_actor(service, client):
    server_id, user_id = uuid4(), uuid4()
    service.return_value = operation(server_id)
    response = await client.get(
        f"/api/v1/servers/{server_id}/deletion",
        headers={
            "X-Discordia-User-Id": str(user_id),
            "X-Discordia-Is-Staff": "true",
        },
    )
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.json()["access_version"] == "9007199254740993"
    actor = service.await_args.args[1]
    assert actor.user_id == user_id and actor.is_staff


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"confirm_server_name": None},
        {"confirm_server_name": 1},
        {"confirm_server_name": True},
        {"confirm_server_name": ""},
        {"confirm_server_name": "   "},
        {"confirm_server_name": "private\x00name"},
        {"confirm_server_name": "private\tname"},
        {"confirm_server_name": "x" * 101},
        {"confirm_server_name": "private", "actor_id": "private"},
    ],
)
async def test_invalid_confirmation_is_safe_and_uncacheable(client, body):
    response = await client.post(
        f"/api/v1/servers/{uuid4()}/deletion",
        json=body,
        headers={"X-Discordia-User-Id": str(uuid4())},
    )
    assert response.status_code == 422
    assert response.json() == {"detail": "Invalid server deletion request"}
    assert response.headers["cache-control"] == "no-store"


async def test_malformed_json_does_not_echo_confirmation(client):
    response = await client.post(
        f"/api/v1/servers/{uuid4()}/deletion",
        content='{"confirm_server_name":"private',
        headers={"X-Discordia-User-Id": str(uuid4()), "Content-Type": "application/json"},
    )
    assert response.status_code == 422
    assert response.json() == {"detail": "Invalid server deletion request"}
    assert response.headers["cache-control"] == "no-store"


@pytest.mark.parametrize("method", ["GET", "POST"])
@pytest.mark.parametrize("identity", [None, "invalid"])
async def test_identity_failures_are_private(client, method, identity):
    headers = {"X-Discordia-Is-Staff": "false"}
    if identity is not None:
        headers["X-Discordia-User-Id"] = identity
    response = await client.request(
        method,
        f"/api/v1/servers/{uuid4()}/deletion",
        headers=headers,
        **({"json": {"confirm_server_name": "private"}} if method == "POST" else {}),
    )
    assert response.status_code == (422 if identity is None else 401)
    assert response.headers["cache-control"] == "no-store"
    assert "private" not in response.text


@pytest.mark.parametrize(
    "staff",
    [
        [],
        [("X-Discordia-Is-Staff", "True")],
        [("X-Discordia-Is-Staff", "false"), ("X-Discordia-Is-Staff", "true")],
    ],
)
async def test_recovery_rejects_missing_noncanonical_or_duplicate_staff(client, staff):
    response = await client.get(
        f"/api/v1/servers/{uuid4()}/deletion",
        headers=[("X-Discordia-User-Id", str(uuid4())), *staff],
    )
    assert response.status_code == 401
    assert response.headers["cache-control"] == "no-store"


@pytest.mark.parametrize("method", ["GET", "POST"])
async def test_malformed_server_id_is_private(client, method):
    response = await client.request(
        method,
        "/api/v1/servers/private/deletion",
        headers={"X-Discordia-User-Id": str(uuid4()), "X-Discordia-Is-Staff": "false"},
        **({"json": {"confirm_server_name": "private"}} if method == "POST" else {}),
    )
    assert response.status_code == 422
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == {"detail": "Invalid server deletion request"}


@pytest.mark.parametrize(
    "code,detail",
    [
        (403, "Current owner required"),
        (404, "Server not found"),
        (404, "Server deletion not found"),
        (409, "Server name confirmation does not match"),
    ],
)
@patch(
    "app.modules.community.server_deletion_router.delete_server_as_owner", new_callable=AsyncMock
)
async def test_owner_domain_errors_are_uncacheable(service, client, code, detail):
    service.side_effect = HTTPException(status_code=code, detail=detail)
    response = await client.post(
        f"/api/v1/servers/{uuid4()}/deletion",
        json={"confirm_server_name": "private"},
        headers={"X-Discordia-User-Id": str(uuid4())},
    )
    assert response.status_code == code
    assert response.json() == {"detail": detail}
    assert response.headers["cache-control"] == "no-store"


async def test_openapi_separates_lossless_owner_result_from_staff_numeric_result(client):
    schema = (await client.get("/openapi.json")).json()
    routes = schema["paths"]["/api/v1/servers/{server_id}/deletion"]
    assert {"202", "401", "403", "404", "409", "422"} <= set(routes["post"]["responses"])
    assert {"200", "401", "404", "422"} <= set(routes["get"]["responses"])
    assert "requestBody" not in routes["get"]
    models = schema["components"]["schemas"]
    assert models["OwnerServerDeletionResponse"]["properties"]["access_version"]["type"] == "string"
    assert models["ServerDeletionResponse"]["properties"]["access_version"]["type"] == "integer"
