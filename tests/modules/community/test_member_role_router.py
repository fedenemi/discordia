"""Exact membership-incarnation endpoints and Servers-owned safe transport outcomes."""

from unittest.mock import ANY, AsyncMock, patch
from uuid import uuid4

import pytest
import pytest_asyncio
from fastapi import HTTPException
from httpx import ASGITransport, AsyncClient
from starlette.requests import Request

from app.core import errors
from app.core.config import GatewayIngressSettings
from app.core.factory import create_app
from app.db.session import get_session
from app.modules.community import schemas

FIELDS = {"server_id", "membership_id", "role_id", "assigned", "access_version"}
PATH = "/api/v1/servers/{server_id}/members/{membership_id}/roles/{role_id}"


@pytest_asyncio.fixture
async def client(settings):
    settings = settings.model_copy(
        update={"gateway": GatewayIngressSettings(service_credential="assignment-router-only")}
    )
    app = create_app(settings=settings)

    async def fake_session():
        yield AsyncMock()

    app.dependency_overrides[get_session] = fake_session
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
        headers={"X-Discordia-Gateway-Authorization": "assignment-router-only"},
    ) as http:
        yield http


def target_path(ids):
    return PATH.format(server_id=ids[0], membership_id=ids[1], role_id=ids[2])


@pytest.mark.parametrize(
    ("method", "symbol", "assigned"),
    [("PUT", "assign_role", True), ("DELETE", "remove_role", False)],
)
async def test_bodyless_resource_delegates_only_trusted_actor(client, method, symbol, assigned):
    ids = [uuid4() for _ in range(3)]
    actor = uuid4()
    response = schemas.MemberRoleResponse(
        server_id=ids[0],
        membership_id=ids[1],
        role_id=ids[2],
        assigned=assigned,
        access_version=2**53 + 1,
    )
    with patch(f"app.modules.community.router.{symbol}", new_callable=AsyncMock) as service:
        service.return_value = response
        result = await client.request(
            method,
            target_path(ids),
            params={"user_id": str(uuid4()), "actor_id": str(uuid4()), "version": 0},
            headers={"X-Discordia-User-Id": str(actor)},
        )
    assert result.status_code == 200
    assert result.headers["Cache-Control"] == "no-store"
    assert result.json() == response.model_dump(mode="json")
    assert set(result.json()) == FIELDS
    assert result.json()["assigned"] is assigned
    assert type(result.json()["access_version"]) is int
    service.assert_awaited_once_with(ANY, actor, *ids)


@pytest.mark.parametrize("method", ["PUT", "DELETE"])
@pytest.mark.parametrize(
    ("status", "detail"),
    [
        (403, "Missing required permission"),
        (404, "Server not found"),
        (404, "Member not found"),
        (404, "Role not found"),
    ],
)
async def test_safe_domain_denials_are_noncacheable(client, method, status, detail):
    symbol = "assign_role" if method == "PUT" else "remove_role"
    with patch(
        f"app.modules.community.router.{symbol}",
        new_callable=AsyncMock,
        side_effect=HTTPException(status_code=status, detail=detail),
    ):
        result = await client.request(
            method,
            target_path([uuid4() for _ in range(3)]),
            headers={"X-Discordia-User-Id": str(uuid4())},
        )
    assert result.status_code == status and result.json() == {"detail": detail}
    assert result.headers["Cache-Control"] == "no-store"


@pytest.mark.parametrize("method", ["PUT", "DELETE"])
@pytest.mark.parametrize("invalid", [0, 1, 2])
async def test_each_malformed_nested_uuid_is_safe_and_noncacheable(client, method, invalid):
    ids = [str(uuid4()) for _ in range(3)]
    ids[invalid] = "not-a-uuid"
    symbol = "assign_role" if method == "PUT" else "remove_role"
    with patch(f"app.modules.community.router.{symbol}", new_callable=AsyncMock) as service:
        result = await client.request(
            method,
            target_path(ids),
            headers={"X-Discordia-User-Id": str(uuid4())},
        )
    assert result.status_code == 422 and result.headers["Cache-Control"] == "no-store"
    assert set(result.json()) == {"detail"}
    assert all({"loc", "msg", "type"} <= set(item) for item in result.json()["detail"])
    service.assert_not_awaited()


@pytest.mark.parametrize("method", ["PUT", "DELETE"])
@pytest.mark.parametrize("identity", [None, "invalid"])
async def test_missing_or_invalid_trusted_identity_keeps_existing_status(client, method, identity):
    symbol = "assign_role" if method == "PUT" else "remove_role"
    with patch(f"app.modules.community.router.{symbol}", new_callable=AsyncMock) as service:
        result = await client.request(
            method,
            target_path([uuid4() for _ in range(3)]),
            headers={} if identity is None else {"X-Discordia-User-Id": identity},
        )
    assert result.status_code == (422 if identity is None else 401)
    assert result.headers["Cache-Control"] == "no-store"
    service.assert_not_awaited()


@pytest.mark.parametrize("method", ["PUT", "DELETE"])
async def test_direct_ingress_rejection_preserves_gateway_contract(client, method):
    result = await client.request(
        method,
        target_path([uuid4() for _ in range(3)]),
        headers={"X-Discordia-Gateway-Authorization": "forged"},
    )
    assert result.status_code == 401
    assert result.json() == {
        "code": "invalid_gateway",
        "message": "Request must use the API Gateway.",
    }
    assert result.headers["Cache-Control"] == "no-store"


def test_openapi_exposes_incarnation_parameters_bodyless_success_and_safe_denials(settings):
    document = create_app(settings=settings).openapi()
    routes = document["paths"][PATH]
    for method in ("put", "delete"):
        operation = routes[method]
        assert "requestBody" not in operation
        assert {"200", "403", "404", "422"} <= set(operation["responses"])
        assert "409" not in operation["responses"]
        shape = operation["responses"]["200"]["content"]["application/json"]["schema"]
        assert shape["$ref"].endswith("/MemberRoleResponse")
        parameters = {p["name"]: p for p in operation["parameters"] if p["in"] == "path"}
        assert set(parameters) == {"server_id", "membership_id", "role_id"}
        assert all(p["required"] and p["schema"]["format"] == "uuid" for p in parameters.values())
        text = str(operation).lower()
        assert "membership" in text and "incarnation" in text
    response = document["components"]["schemas"]["MemberRoleResponse"]
    assert set(response["properties"]) == FIELDS and set(response["required"]) == FIELDS
    # Existing role catalog routes remain present and retain their independent shapes.
    assert {"get", "post"} <= set(document["paths"]["/api/v1/servers/{server_id}/roles"])


@pytest.mark.parametrize(
    ("suffix", "expected"),
    [
        ("bad/roles", True),
        ("bad/members/bad/roles/bad", True),
        ("bad/members/bad/roles/bad/permissions", False),
        ("bad/members/bad/channels/bad", False),
        ("bad/roles/bad", False),
        ("bad/members/bad/roles", False),
    ],
)
def test_cache_error_classifier_keeps_exact_route_families(suffix, expected):
    request = Request(
        {
            "type": "http",
            "scheme": "http",
            "server": ("test", 80),
            "root_path": "",
            "path": "/api/v1/servers/" + suffix,
            "query_string": b"",
            "headers": [],
        }
    )
    assert errors._is_administrative_path(request) is expected
