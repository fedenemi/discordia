"""Replacement delegates trusted identity and keeps current role outcomes private."""

from unittest.mock import ANY, AsyncMock, patch
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.core.factory import create_app
from tests.modules.community.test_role_router import FIELDS, client, role_response

# Reuse the established ingress/session fixture without a second transport setup.
__all__ = ["client"]


def endpoint(server_id=None, role_id=None):
    return f"/api/v1/servers/{server_id or uuid4()}/roles/{role_id or uuid4()}/permissions"


@patch("app.modules.community.router.replace_role_permissions", new_callable=AsyncMock)
async def test_replacement_returns_common_role_and_trusted_actor(replace, client):
    server_id, role_id, actor = uuid4(), uuid4(), uuid4()
    replace.return_value = role_response(server_id).model_copy(
        update={"id": role_id, "permissions": ["manage_messages", "view_channels"], "version": 2}
    )
    result = await client.put(
        endpoint(server_id, role_id),
        json={"permissions": ["view_channels", "manage_messages", "view_channels"], "version": 1},
        headers={"X-Discordia-User-Id": str(actor)},
    )
    assert result.status_code == 200 and result.headers["Cache-Control"] == "no-store"
    assert set(result.json()) == FIELDS
    assert result.json() == replace.return_value.model_dump(mode="json")
    request = replace.await_args.args[4]
    assert request.permissions == ["manage_messages", "view_channels"] and request.version == 1
    replace.assert_awaited_once_with(ANY, actor, server_id, role_id, request)


@pytest.mark.parametrize(
    ("status", "detail"),
    [
        (403, "Missing required permission"),
        (404, "Server not found"),
        (404, "Role not found"),
        (409, "Role version conflict"),
        (409, "Cannot remove your own administrator permission"),
    ],
)
@patch("app.modules.community.router.replace_role_permissions", new_callable=AsyncMock)
async def test_expected_replacement_errors_are_safe_and_noncacheable(
    replace, client, status, detail
):
    replace.side_effect = HTTPException(status_code=status, detail=detail)
    result = await client.put(
        endpoint(),
        json={"permissions": [], "version": 1},
        headers={"X-Discordia-User-Id": str(uuid4())},
    )
    assert result.status_code == status and result.json() == {"detail": detail}
    assert result.headers["Cache-Control"] == "no-store"


@pytest.mark.parametrize("identity", [None, "not-a-uuid"])
@patch("app.modules.community.router.replace_role_permissions", new_callable=AsyncMock)
async def test_invalid_trusted_identity_is_noncacheable(replace, client, identity):
    result = await client.put(
        endpoint(),
        json={"permissions": [], "version": 1},
        headers={} if identity is None else {"X-Discordia-User-Id": identity},
    )
    assert result.status_code == (422 if identity is None else 401)
    assert result.headers["Cache-Control"] == "no-store"
    replace.assert_not_awaited()


@pytest.mark.parametrize("ids", [("bad", None), (None, "bad"), ("bad", "bad")])
@patch("app.modules.community.router.replace_role_permissions", new_callable=AsyncMock)
async def test_malformed_uuid_paths_keep_no_store(replace, client, ids):
    result = await client.put(
        endpoint(*ids),
        json={"permissions": [], "version": 1},
        headers={"X-Discordia-User-Id": str(uuid4())},
    )
    assert result.status_code == 422 and result.headers["Cache-Control"] == "no-store"
    replace.assert_not_awaited()


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"permissions": None, "version": 1},
        {"permissions": ["root"], "version": 1},
        {"permissions": [], "version": "1"},
        {"permissions": [], "version": 2**63},
        {"permissions": [], "version": 1, "actor_id": str(uuid4())},
    ],
)
@patch("app.modules.community.router.replace_role_permissions", new_callable=AsyncMock)
async def test_invalid_body_does_not_delegate(replace, client, body):
    result = await client.put(endpoint(), json=body, headers={"X-Discordia-User-Id": str(uuid4())})
    assert result.status_code == 422 and result.headers["Cache-Control"] == "no-store"
    replace.assert_not_awaited()


@patch("app.modules.community.router.replace_role_permissions", new_callable=AsyncMock)
async def test_malformed_json_does_not_delegate(replace, client):
    result = await client.put(
        endpoint(),
        content=b'{"permissions":',
        headers={"Content-Type": "application/json", "X-Discordia-User-Id": str(uuid4())},
    )
    assert result.status_code == 422 and result.headers["Cache-Control"] == "no-store"
    replace.assert_not_awaited()


def test_openapi_documents_replacement_revision_errors_and_common_response(settings):
    document = create_app(settings=settings).openapi()
    operation = document["paths"]["/api/v1/servers/{server_id}/roles/{role_id}/permissions"]["put"]
    assert {"200", "401", "403", "404", "409", "422"} <= set(operation["responses"])
    response = operation["responses"]["200"]["content"]["application/json"]["schema"]
    assert response["$ref"].endswith("/RoleResponse")
    body = operation["requestBody"]
    assert body["required"] is True
    assert body["content"]["application/json"]["schema"]["$ref"].endswith(
        "/ReplaceRolePermissionsRequest"
    )
    schema = document["components"]["schemas"]["ReplaceRolePermissionsRequest"]
    assert set(schema["properties"]) == set(schema["required"]) == {"permissions", "version"}
    assert schema["additionalProperties"] is False
    assert schema["properties"]["version"]["minimum"] == 1
    assert schema["properties"]["version"]["maximum"] == 2**63 - 1
    description = operation["description"].lower()
    assert "replac" in description and "version" in description and "no-store" in description
    assert "post" in document["paths"]["/api/v1/servers/{server_id}/roles"]
    assert "get" in document["paths"]["/api/v1/servers/{server_id}/roles"]
