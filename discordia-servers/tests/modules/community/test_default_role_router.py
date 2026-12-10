"""Exact PUT selection transport, trusted actor delegation and cache behavior."""

from unittest.mock import ANY, AsyncMock, patch
from uuid import uuid4

import pytest
import pytest_asyncio
from fastapi import HTTPException
from httpx import ASGITransport, AsyncClient

from app.core.config import GatewayIngressSettings
from app.core.factory import create_app
from app.db.session import get_session
from app.modules.community.schemas import RoleResponse, SelectDefaultRoleRequest

FIELDS = {"id", "server_id", "name", "permissions", "hierarchy_position", "version", "is_default"}
SERVICE = "app.modules.community.router.select_default_role"


@pytest_asyncio.fixture
async def client(settings):
    settings = settings.model_copy(
        update={"gateway": GatewayIngressSettings(service_credential="default-role-router-only")}
    )
    app = create_app(settings=settings)

    async def session():
        yield AsyncMock()

    app.dependency_overrides[get_session] = session
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
        headers={"X-Discordia-Gateway-Authorization": "default-role-router-only"},
    ) as http:
        yield http


async def test_put_returns_existing_role_and_delegates_trusted_actor(client):
    server, actor, target = uuid4(), uuid4(), uuid4()
    role = RoleResponse(
        id=target,
        server_id=server,
        name="Study",
        permissions=["view_channels"],
        hierarchy_position=5,
        version=8,
        is_default=True,
    )
    with patch(SERVICE, new_callable=AsyncMock, return_value=role) as select:
        response = await client.put(
            f"/api/v1/servers/{server}/default-role",
            json={"role_id": str(target)},
            headers={"X-Discordia-User-Id": str(actor)},
        )
    assert response.status_code == 200 and response.headers["Cache-Control"] == "no-store"
    assert response.json() == role.model_dump(mode="json") and set(response.json()) == FIELDS
    request = select.await_args.args[3]
    assert isinstance(request, SelectDefaultRoleRequest) and request.role_id == target
    select.assert_awaited_once_with(ANY, actor, server, request)


@pytest.mark.parametrize(
    ("status", "detail"),
    [(403, "Missing required permission"), (404, "Server not found"), (404, "Role not found")],
)
async def test_expected_denials_have_safe_body_and_no_store(client, status, detail):
    with patch(SERVICE, new_callable=AsyncMock, side_effect=HTTPException(status, detail)):
        response = await client.put(
            f"/api/v1/servers/{uuid4()}/default-role",
            json={"role_id": str(uuid4())},
            headers={"X-Discordia-User-Id": str(uuid4())},
        )
    assert response.status_code == status and response.json() == {"detail": detail}
    assert response.headers["Cache-Control"] == "no-store"


@pytest.mark.parametrize("identity", [None, "not-a-uuid"])
@pytest.mark.parametrize("server", ["valid", "not-a-uuid"])
async def test_identity_and_malformed_path_errors_are_noncacheable(client, identity, server):
    with patch(SERVICE, new_callable=AsyncMock) as select:
        response = await client.put(
            f"/api/v1/servers/{uuid4() if server == 'valid' else server}/default-role",
            json={"role_id": str(uuid4())},
            headers={} if identity is None else {"X-Discordia-User-Id": identity},
        )
    assert response.status_code == (422 if identity is None else 401)
    assert response.headers["Cache-Control"] == "no-store"
    select.assert_not_awaited()


async def test_invalid_path_with_valid_identity_is_noncacheable(client):
    with patch(SERVICE, new_callable=AsyncMock) as select:
        response = await client.put(
            "/api/v1/servers/not-a-uuid/default-role",
            json={"role_id": str(uuid4())},
            headers={"X-Discordia-User-Id": str(uuid4())},
        )
    assert response.status_code == 422 and response.headers["Cache-Control"] == "no-store"
    select.assert_not_awaited()


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"role_id": None},
        {"role_id": "wrong"},
        {"role_id": 1},
        {"role_id": str(uuid4()), "actor_user_id": str(uuid4())},
    ],
)
async def test_invalid_body_is_noncacheable_and_never_delegated(client, body):
    with patch(SERVICE, new_callable=AsyncMock) as select:
        response = await client.put(
            f"/api/v1/servers/{uuid4()}/default-role",
            json=body,
            headers={"X-Discordia-User-Id": str(uuid4())},
        )
    assert response.status_code == 422 and response.headers["Cache-Control"] == "no-store"
    assert "Traceback" not in response.text
    select.assert_not_awaited()


async def test_malformed_json_is_noncacheable(client):
    with patch(SERVICE, new_callable=AsyncMock) as select:
        response = await client.put(
            f"/api/v1/servers/{uuid4()}/default-role",
            content=b'{"role_id":',
            headers={"Content-Type": "application/json", "X-Discordia-User-Id": str(uuid4())},
        )
    assert response.status_code == 422 and response.headers["Cache-Control"] == "no-store"
    select.assert_not_awaited()


async def test_direct_ingress_rejection_retains_gateway_boundary(client):
    with patch(SERVICE, new_callable=AsyncMock) as select:
        response = await client.put(
            f"/api/v1/servers/{uuid4()}/default-role",
            json={"role_id": str(uuid4())},
            headers={
                "X-Discordia-User-Id": str(uuid4()),
                "X-Discordia-Gateway-Authorization": "forged",
            },
        )
    assert response.status_code == 401
    assert response.json() == {
        "code": "invalid_gateway",
        "message": "Request must use the API Gateway.",
    }
    assert response.headers["Cache-Control"] == "no-store"
    select.assert_not_awaited()


def test_openapi_uses_one_uuid_request_and_existing_unwrapped_response(settings):
    document = create_app(settings=settings).openapi()
    operation = document["paths"]["/api/v1/servers/{server_id}/default-role"]["put"]
    assert {"200", "403", "404", "422"} <= set(operation["responses"])
    response_schema = operation["responses"]["200"]["content"]["application/json"]["schema"]
    body_schema = operation["requestBody"]["content"]["application/json"]["schema"]
    assert response_schema["$ref"].endswith("/RoleResponse")
    assert body_schema["$ref"].endswith("/SelectDefaultRoleRequest")
    request = document["components"]["schemas"]["SelectDefaultRoleRequest"]
    assert request["required"] == ["role_id"] and set(request["properties"]) == {"role_id"}
    assert request["properties"]["role_id"]["format"] == "uuid"
    assert request["additionalProperties"] is False
    assert set(document["components"]["schemas"]["RoleResponse"]["properties"]) == FIELDS
