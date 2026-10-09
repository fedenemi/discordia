"""Trusted actor delegation, validation, privacy and safe non-cacheable enumeration."""

from unittest.mock import ANY, AsyncMock, patch
from uuid import uuid4

import pytest
import pytest_asyncio
from fastapi import HTTPException
from httpx import ASGITransport, AsyncClient

from app.core.config import GatewayIngressSettings
from app.core.factory import create_app
from app.db.session import get_session
from app.modules.community.schemas import RoleMemberListResponse, RoleMemberResponse


@pytest_asyncio.fixture
async def client(settings):
    settings = settings.model_copy(
        update={"gateway": GatewayIngressSettings(service_credential="role-member-test-only")}
    )
    app = create_app(settings=settings)

    async def fake_session():
        yield AsyncMock()

    app.dependency_overrides[get_session] = fake_session
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
        headers={"X-Discordia-Gateway-Authorization": "role-member-test-only"},
    ) as http:
        yield http


@pytest.fixture
def listing():
    with patch(
        "app.modules.community.router.list_role_members", new_callable=AsyncMock, create=True
    ) as service:
        yield service


def path(server=None, role=None):
    return f"/api/v1/servers/{server or uuid4()}/roles/{role or uuid4()}/members"


@pytest.mark.parametrize("explicit", [False, True])
async def test_exact_response_and_trusted_actor_query_delegation(client, listing, explicit):
    server, role, actor, anchor = uuid4(), uuid4(), uuid4(), uuid4()
    member = RoleMemberResponse(membership_id=uuid4(), user_id=uuid4())
    listing.return_value = RoleMemberListResponse(
        members=[member], next_cursor=member.membership_id
    )
    result = await client.get(
        path(server, role),
        params={"limit": 1, "cursor": str(anchor)} if explicit else {},
        headers={"X-Discordia-User-Id": str(actor)},
    )
    assert result.status_code == 200 and result.headers["Cache-Control"] == "no-store"
    assert result.json() == listing.return_value.model_dump(mode="json")
    assert set(result.json()["members"][0]) == {"membership_id", "user_id"}
    listing.assert_awaited_once_with(
        ANY, actor, server, role, 1 if explicit else 50, anchor if explicit else None
    )


@pytest.mark.parametrize(
    "query",
    [
        "limit=0",
        "limit=101",
        "limit=wrong",
        "limit=1.5",
        "cursor=wrong",
        "offset=1",
        "user_id=wrong",
    ],
)
async def test_invalid_query_is_noncacheable_before_service(client, listing, query):
    result = await client.get(path() + "?" + query, headers={"X-Discordia-User-Id": str(uuid4())})
    assert result.status_code == 422 and result.headers["Cache-Control"] == "no-store"
    listing.assert_not_awaited()


@pytest.mark.parametrize("server,role", [("wrong", None), (None, "wrong"), ("wrong", "wrong")])
async def test_malformed_path_is_noncacheable(client, listing, server, role):
    result = await client.get(path(server, role), headers={"X-Discordia-User-Id": str(uuid4())})
    assert result.status_code == 422 and result.headers["Cache-Control"] == "no-store"
    listing.assert_not_awaited()


@pytest.mark.parametrize("actor,status", [(None, 422), ("wrong", 401)])
async def test_identity_validation_is_noncacheable(client, listing, actor, status):
    result = await client.get(
        path(), headers={} if actor is None else {"X-Discordia-User-Id": actor}
    )
    assert result.status_code == status and result.headers["Cache-Control"] == "no-store"
    listing.assert_not_awaited()


@pytest.mark.parametrize(
    "status,detail",
    [
        (403, "Missing required permission"),
        (404, "Server not found"),
        (404, "Role not found"),
        (422, "Invalid role member list cursor"),
    ],
)
async def test_domain_error_body_and_caching(client, listing, status, detail):
    listing.side_effect = HTTPException(status_code=status, detail=detail)
    result = await client.get(path(), headers={"X-Discordia-User-Id": str(uuid4())})
    assert result.status_code == status and result.json() == {"detail": detail}
    assert result.headers["Cache-Control"] == "no-store"


async def test_ingress_error_preserves_existing_contract(client, listing):
    result = await client.get(
        path(),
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
    listing.assert_not_awaited()


def test_openapi_documents_bounded_reference_response_and_errors(settings):
    document = create_app(settings=settings).openapi()
    operation = document["paths"]["/api/v1/servers/{server_id}/roles/{role_id}/members"]["get"]
    assert {"200", "403", "404", "422"} <= set(operation["responses"])
    response = operation["responses"]["200"]["content"]["application/json"]["schema"]
    assert response["$ref"].endswith("/RoleMemberListResponse")
    schemas = document["components"]["schemas"]
    assert set(schemas["RoleMemberResponse"]["properties"]) == {"membership_id", "user_id"}
    assert set(schemas["RoleMemberResponse"]["required"]) == {"membership_id", "user_id"}
    assert set(schemas["RoleMemberListResponse"]["properties"]) == {"members", "next_cursor"}
    query = {item["name"]: item for item in operation["parameters"]}
    assert query["limit"]["schema"]["minimum"] == 1
    assert query["limit"]["schema"]["maximum"] == 100
    assert query["limit"]["schema"]["default"] == 50
    assert "membership" in str(query["cursor"]).lower()
