"""Privileged reads use trusted actors and cache-safe exact route families."""

from types import SimpleNamespace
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
from tests.modules.community.test_member_read_schemas import (
    PAGE_FIELDS,
    PRESENTATION_FIELDS,
    SNAPSHOT_FIELDS,
    snapshot,
)

ROUTES = [
    (
        "/api/v1/servers/{server_id}/members",
        "list_role_management_members",
        "RoleManagementMemberPage",
    ),
    (
        "/api/v1/servers/{server_id}/members/{membership_id}/roles",
        "read_member_roles",
        "MemberRoleSnapshotPage",
    ),
]


@pytest_asyncio.fixture
async def client(settings):
    settings = settings.model_copy(
        update={"gateway": GatewayIngressSettings(service_credential="member-read-router-only")}
    )
    app = create_app(settings=settings)

    async def fake_session():
        yield AsyncMock()

    app.dependency_overrides[get_session] = fake_session
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
        headers={"X-Discordia-Gateway-Authorization": "member-read-router-only"},
    ) as http:
        yield http


@pytest.mark.parametrize(("route", "symbol", "shape"), ROUTES)
async def test_bodyless_reads_delegate_only_trusted_actor(client, route, symbol, shape):
    actor, server_id, membership_id = uuid4(), uuid4(), uuid4()
    result = snapshot(str(2**63 - 1)) | {"server_id": server_id, "membership_id": membership_id}
    if shape == "RoleManagementMemberPage":
        result = dict(
            server_id=server_id, access_version=str(2**63 - 1), members=[], next_cursor=None
        )
    response = getattr(schemas, shape)(**result)
    with patch(
        f"app.modules.community.member_reads_router.{symbol}", new_callable=AsyncMock
    ) as call:
        call.return_value = response
        received = await client.get(
            route.format(server_id=server_id, membership_id=membership_id),
            params={"limit": 1, "cursor": "opaque-position", "user_id": str(uuid4())},
            headers={"X-Discordia-User-Id": str(actor)},
        )
    assert received.status_code == 200 and received.headers["Cache-Control"] == "no-store"
    assert received.json() == response.model_dump(mode="json")
    ids = (server_id,) if shape == "RoleManagementMemberPage" else (server_id, membership_id)
    call.assert_awaited_once_with(ANY, actor, *ids, limit=1, cursor="opaque-position")


@pytest.mark.parametrize(("route", "symbol", "shape"), ROUTES)
@pytest.mark.parametrize(
    ("status", "detail"),
    [
        (403, "Missing required permission"),
        (404, "Server not found"),
        (404, "Member not found"),
        (409, "Member read version conflict"),
        (422, "Invalid member read cursor"),
    ],
)
async def test_domain_errors_are_safe_and_noncacheable(
    client, route, symbol, shape, status, detail
):
    with patch(
        f"app.modules.community.member_reads_router.{symbol}",
        new_callable=AsyncMock,
        side_effect=HTTPException(status_code=status, detail=detail),
    ):
        response = await client.get(
            route.format(server_id=uuid4(), membership_id=uuid4()),
            headers={"X-Discordia-User-Id": str(uuid4())},
        )
    assert response.status_code == status and response.json() == {"detail": detail}
    assert response.headers["Cache-Control"] == "no-store"


@pytest.mark.parametrize(("route", "symbol", "shape"), ROUTES)
@pytest.mark.parametrize(
    "params",
    [{"limit": 0}, {"limit": 101}, {"limit": "1.5"}, {"cursor": ""}, {"cursor": "x" * 513}],
)
async def test_query_validation_is_safe_and_noncacheable(client, route, symbol, shape, params):
    response = await client.get(
        route.format(server_id=uuid4(), membership_id=uuid4()),
        params=params,
        headers={"X-Discordia-User-Id": str(uuid4())},
    )
    assert response.status_code == 422 and response.headers["Cache-Control"] == "no-store"
    assert set(response.json()) == {"detail"}


@pytest.mark.parametrize("route", [ROUTES[0][0], ROUTES[1][0]])
@pytest.mark.parametrize("identity", [None, "invalid"])
async def test_identity_errors_keep_existing_status_and_no_store(client, route, identity):
    response = await client.get(
        route.format(server_id=uuid4(), membership_id=uuid4()),
        headers={} if identity is None else {"X-Discordia-User-Id": identity},
    )
    assert response.status_code == (422 if identity is None else 401)
    assert response.headers["Cache-Control"] == "no-store"


@pytest.mark.parametrize("route", [ROUTES[0][0], ROUTES[1][0]])
async def test_direct_ingress_preserves_existing_gateway_error(client, route):
    response = await client.get(
        route.format(server_id=uuid4(), membership_id=uuid4()),
        headers={"X-Discordia-Gateway-Authorization": "forged"},
    )
    assert response.status_code == 401
    assert response.json() == {
        "code": "invalid_gateway",
        "message": "Request must use the API Gateway.",
    }


@pytest.mark.parametrize(
    "path",
    [
        "/api/v1/servers/bad/members",
        "/api/v1/servers/bad/members/bad/roles",
        f"/api/v1/servers/{uuid4()}/members/bad/roles",
    ],
)
async def test_each_bad_uuid_is_validation_with_no_store(client, path):
    response = await client.get(path, headers={"X-Discordia-User-Id": str(uuid4())})
    assert response.status_code == 422 and response.headers["Cache-Control"] == "no-store"


@pytest.mark.parametrize(
    ("suffix", "expected"),
    [
        ("bad/members", True),
        ("bad/members/bad/roles", True),
        ("bad/members/bad/roles/bad/permissions", False),
        ("bad/members/bad", False),
    ],
)
def test_no_store_classifier_matches_only_owned_shapes(suffix, expected):
    request = Request({"type": "http", "path": "/api/v1/servers/" + suffix, "headers": []})
    assert errors._is_administrative_path(request) is expected


def test_openapi_describes_partial_pages_and_presentation_limits(settings):
    document = create_app(settings=settings).openapi()
    for route, _, name in ROUTES:
        operation = document["paths"][route]["get"]
        assert "requestBody" not in operation
        assert {"200", "403", "404", "409", "422"} <= set(operation["responses"])
        assert operation["responses"]["200"]["content"]["application/json"]["schema"][
            "$ref"
        ].endswith("/" + name)
        query = {p["name"]: p["schema"] for p in operation["parameters"] if p["in"] == "query"}
        assert query["limit"]["default"] == 50
        assert query["limit"]["minimum"] == 1 and query["limit"]["maximum"] == 100
        paths = [p for p in operation["parameters"] if p["in"] == "path"]
        assert all(p["required"] and p["schema"]["format"] == "uuid" for p in paths)
    components = document["components"]["schemas"]
    for name, fields in [
        ("RoleManagementMemberPage", PAGE_FIELDS),
        ("MemberRoleSnapshotPage", SNAPSHOT_FIELDS),
        ("MemberPermissionPresentation", PRESENTATION_FIELDS),
    ]:
        assert set(components[name]["properties"]) == fields
        assert set(components[name]["required"]) == fields
    text = str(components["MemberRoleSnapshotPage"]).lower()
    assert "every" in text and "page" in text and "partial" in text
    text = str(components["MemberPermissionPresentation"]).lower()
    assert "server" in text and "channel" in text and "execution" in text and "mute" in text


@pytest.mark.parametrize("privileged", [False, True])
async def test_ban_only_router_uses_distinct_service_authority(client, privileged):
    actor, server_id, member_id = uuid4(), uuid4(), uuid4()
    path = f"/api/v1/servers/{server_id}/members"
    if privileged:
        path += f"/{member_id}/roles?cursor=invalid"
    with (
        patch(
            "app.modules.community.repository.find_server_for_member",
            return_value=SimpleNamespace(id=server_id, access_version=1),
        ),
        patch(
            "app.modules.community.repository.get_effective_permissions",
            return_value=(False, {"ban_members"}),
        ),
        patch(
            "app.modules.community.role_repository.find_member_read_actor_membership_id",
            return_value=uuid4(),
        ),
        patch(
            "app.modules.community.role_repository.read_member_read_page",
            return_value=([(member_id, uuid4())], False),
        ),
        patch("app.modules.community.role_repository.find_member_read_target") as target,
    ):
        response = await client.get(path, headers={"X-Discordia-User-Id": str(actor)})
    assert response.headers["Cache-Control"] == "no-store"
    target.assert_not_awaited()
    if privileged:
        assert response.status_code == 403
        assert response.json() == {"detail": "Missing required permission"}
    else:
        assert response.status_code == 200
        assert set(response.json()) == PAGE_FIELDS
        assert set(response.json()["members"][0]) == {"membership_id", "user_id"}
