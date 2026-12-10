"""Thin role HTTP delegation, exact public shapes and non-cacheable errors."""

from unittest.mock import ANY, AsyncMock, patch
from uuid import uuid4

import pytest
import pytest_asyncio
from fastapi import HTTPException
from httpx import ASGITransport, AsyncClient

from app.core.config import GatewayIngressSettings
from app.core.factory import create_app
from app.db.session import get_session
from app.modules.community.schemas import ReorderRoleResponse, RoleListResponse, RoleResponse

BASELINE = ["connect_voice", "create_invites", "send_messages", "speak", "view_channels"]
FIELDS = {"id", "server_id", "name", "permissions", "hierarchy_position", "version", "is_default"}


@pytest_asyncio.fixture
async def client(settings):
    settings = settings.model_copy(
        update={"gateway": GatewayIngressSettings(service_credential="role-router-test-only")}
    )
    app = create_app(settings=settings)

    async def fake_session():
        yield AsyncMock()

    app.dependency_overrides[get_session] = fake_session
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
        headers={"X-Discordia-Gateway-Authorization": "role-router-test-only"},
    ) as http:
        yield http


def role_response(server_id):
    return RoleResponse(
        id=uuid4(),
        server_id=server_id,
        name="Study Rooms",
        permissions=BASELINE,
        hierarchy_position=8,
        version=1,
        is_default=False,
    )


@patch("app.modules.community.router.create_role", new_callable=AsyncMock)
async def test_create_returns_unwrapped_role_and_delegates_trusted_identity(create, client):
    server_id, actor = uuid4(), uuid4()
    create.return_value = role_response(server_id)
    result = await client.post(
        f"/api/v1/servers/{server_id}/roles",
        json={"name": "  Study Rooms  "},
        headers={"X-Discordia-User-Id": str(actor)},
    )
    assert result.status_code == 201 and result.headers["Cache-Control"] == "no-store"
    assert result.json() == create.return_value.model_dump(mode="json")
    assert set(result.json()) == FIELDS
    request = create.await_args.args[3]
    assert request.name == "Study Rooms"
    create.assert_awaited_once_with(ANY, actor, server_id, request)


@pytest.mark.parametrize("explicit_query", [False, True])
@patch("app.modules.community.router.list_roles", new_callable=AsyncMock)
async def test_catalog_envelope_and_bounded_query_delegation(listing, client, explicit_query):
    server_id, actor, cursor = uuid4(), uuid4(), uuid4()
    role = role_response(server_id)
    listing.return_value = RoleListResponse(
        roles=[role], access_version="9007199254740993", next_cursor=role.id
    )
    suffix = f"?limit=1&cursor={cursor}" if explicit_query else ""
    result = await client.get(
        f"/api/v1/servers/{server_id}/roles{suffix}",
        headers={"X-Discordia-User-Id": str(actor)},
    )
    assert result.status_code == 200 and result.headers["Cache-Control"] == "no-store"
    assert result.json() == listing.return_value.model_dump(mode="json")
    assert set(result.json()) == {"roles", "access_version", "next_cursor"}
    listing.assert_awaited_once_with(
        ANY, actor, server_id, 1 if explicit_query else 50, cursor if explicit_query else None
    )


@patch("app.modules.community.router.reorder_role", new_callable=AsyncMock)
async def test_reorder_delegates_relative_command_and_returns_committed_revision(reorder, client):
    server_id, actor, role_id, before_role_id = uuid4(), uuid4(), uuid4(), uuid4()
    role = role_response(server_id)
    reorder.return_value = ReorderRoleResponse(role=role, access_version="8")
    result = await client.put(
        f"/api/v1/servers/{server_id}/roles/order",
        json={
            "role_id": str(role_id),
            "before_role_id": str(before_role_id),
            "access_version": "7",
        },
        headers={"X-Discordia-User-Id": str(actor)},
    )
    assert result.status_code == 200 and result.headers["Cache-Control"] == "no-store"
    assert result.json() == reorder.return_value.model_dump(mode="json")
    request = reorder.await_args.args[3]
    assert request.role_id == role_id and request.before_role_id == before_role_id
    assert request.access_version == "7"
    reorder.assert_awaited_once_with(ANY, actor, server_id, request)


@pytest.mark.parametrize("method", ["GET", "POST"])
@pytest.mark.parametrize(
    ("status", "detail"),
    [
        (403, "Missing required permission"),
        (404, "Server not found"),
        (422, "Invalid role list cursor"),
    ],
)
async def test_expected_domain_errors_keep_safe_body_and_no_store(client, method, status, detail):
    symbol = "create_role" if method == "POST" else "list_roles"
    with patch(
        f"app.modules.community.router.{symbol}",
        new_callable=AsyncMock,
        side_effect=HTTPException(status_code=status, detail=detail),
    ):
        result = await client.request(
            method,
            f"/api/v1/servers/{uuid4()}/roles",
            json={"name": "Study"} if method == "POST" else None,
            headers={"X-Discordia-User-Id": str(uuid4())},
        )
    assert result.status_code == status and result.json() == {"detail": detail}
    assert result.headers["Cache-Control"] == "no-store"


@pytest.mark.parametrize("method", ["GET", "POST"])
@pytest.mark.parametrize("identity", [None, "not-a-uuid"])
async def test_missing_and_malformed_identity_errors_are_noncacheable(client, method, identity):
    symbol = "create_role" if method == "POST" else "list_roles"
    with patch(f"app.modules.community.router.{symbol}", new_callable=AsyncMock) as service:
        result = await client.request(
            method,
            f"/api/v1/servers/{uuid4()}/roles",
            json={"name": "Study"} if method == "POST" else None,
            headers={} if identity is None else {"X-Discordia-User-Id": identity},
        )
    assert result.status_code == (422 if identity is None else 401)
    assert result.headers["Cache-Control"] == "no-store"
    service.assert_not_awaited()


@pytest.mark.parametrize("method", ["GET", "POST"])
async def test_invalid_path_is_noncacheable_before_delegation(client, method):
    symbol = "create_role" if method == "POST" else "list_roles"
    with patch(f"app.modules.community.router.{symbol}", new_callable=AsyncMock) as service:
        result = await client.request(
            method,
            "/api/v1/servers/not-a-uuid/roles",
            json={"name": "Study"} if method == "POST" else None,
            headers={"X-Discordia-User-Id": str(uuid4())},
        )
    assert result.status_code == 422 and result.headers["Cache-Control"] == "no-store"
    service.assert_not_awaited()


@pytest.mark.parametrize("query", ["limit=0", "limit=101", "limit=wrong", "cursor=wrong"])
@patch("app.modules.community.router.list_roles", new_callable=AsyncMock)
async def test_invalid_query_is_noncacheable_before_delegation(listing, client, query):
    result = await client.get(
        f"/api/v1/servers/{uuid4()}/roles?{query}",
        headers={"X-Discordia-User-Id": str(uuid4())},
    )
    assert result.status_code == 422 and result.headers["Cache-Control"] == "no-store"
    listing.assert_not_awaited()


@pytest.mark.parametrize(
    "body",
    [{}, {"name": "\tStudy\t"}, {"name": None}, {"name": "Study", "permissions": []}],
)
@patch("app.modules.community.router.create_role", new_callable=AsyncMock)
async def test_invalid_body_is_noncacheable_before_delegation(create, client, body):
    result = await client.post(
        f"/api/v1/servers/{uuid4()}/roles",
        json=body,
        headers={"X-Discordia-User-Id": str(uuid4())},
    )
    assert result.status_code == 422 and result.headers["Cache-Control"] == "no-store"
    create.assert_not_awaited()


@patch("app.modules.community.router.create_role", new_callable=AsyncMock)
async def test_malformed_json_is_noncacheable(create, client):
    result = await client.post(
        f"/api/v1/servers/{uuid4()}/roles",
        content=b'{"name":',
        headers={"Content-Type": "application/json", "X-Discordia-User-Id": str(uuid4())},
    )
    assert result.status_code == 422 and result.headers["Cache-Control"] == "no-store"
    create.assert_not_awaited()


@pytest.mark.parametrize("method", ["GET", "POST"])
async def test_direct_ingress_rejection_preserves_gateway_boundary(client, method):
    symbol = "create_role" if method == "POST" else "list_roles"
    with patch(f"app.modules.community.router.{symbol}", new_callable=AsyncMock) as service:
        result = await client.request(
            method,
            f"/api/v1/servers/{uuid4()}/roles",
            json={"name": "Study"} if method == "POST" else None,
            headers={
                "X-Discordia-User-Id": str(uuid4()),
                "X-Discordia-Gateway-Authorization": "forged",
            },
        )
    assert result.status_code == 401
    assert result.json() == {
        "code": "invalid_gateway",
        "message": "Request must use the API Gateway.",
    }
    assert result.headers["Cache-Control"] == "no-store"
    service.assert_not_awaited()


def test_openapi_describes_common_object_routes_and_safe_outcomes(settings):
    document = create_app(settings=settings).openapi()
    routes = document["paths"]["/api/v1/servers/{server_id}/roles"]
    schemas = document["components"]["schemas"]
    for method, status, shape in [
        ("post", "201", "RoleResponse"),
        ("get", "200", "RoleListResponse"),
    ]:
        operation = routes[method]
        assert {"403", "404", "422"} <= set(operation["responses"])
        response = operation["responses"][status]["content"]["application/json"]["schema"]
        assert response["$ref"].endswith("/" + shape)
    assert set(schemas["RoleResponse"]["properties"]) == FIELDS
    assert set(schemas["RoleResponse"]["required"]) == FIELDS
    assert set(schemas["RoleListResponse"]["properties"]) == {
        "roles",
        "access_version",
        "next_cursor",
    }
    assert set(schemas["CreateRoleRequest"]["properties"]) == {"name"}
    assert schemas["CreateRoleRequest"]["additionalProperties"] is False
    query = {item["name"]: item for item in routes["get"]["parameters"]}
    assert query["limit"]["schema"]["minimum"] == 1
    assert query["limit"]["schema"]["maximum"] == 100
    assert query["limit"]["schema"]["default"] == 50
    reorder = document["paths"]["/api/v1/servers/{server_id}/roles/order"]["put"]
    assert {"401", "403", "404", "409", "422"} <= set(reorder["responses"])
    assert reorder["responses"]["200"]["content"]["application/json"]["schema"]["$ref"].endswith(
        "/ReorderRoleResponse"
    )
    assert set(schemas["ReorderRoleRequest"]["properties"]) == {
        "role_id",
        "before_role_id",
        "access_version",
    }
    assert schemas["ReorderRoleRequest"]["additionalProperties"] is False
