"""The DELETE boundary validates input and awaits the committed service result."""

import asyncio
from unittest.mock import ANY, AsyncMock, patch
from uuid import uuid4

import pytest
import pytest_asyncio
from fastapi import HTTPException
from httpx import ASGITransport, AsyncClient

from app.core.config import GatewayIngressSettings
from app.core.factory import create_app
from app.db.session import get_session
from app.modules.community.schemas import DeleteRoleRequest

SERVICE = "app.modules.community.router.delete_role"


@pytest_asyncio.fixture
async def client(settings):
    settings = settings.model_copy(
        update={"gateway": GatewayIngressSettings(service_credential="deletion-router-only")}
    )
    app = create_app(settings=settings)

    async def session():
        yield AsyncMock()

    app.dependency_overrides[get_session] = session
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
        headers={"X-Discordia-Gateway-Authorization": "deletion-router-only"},
    ) as http:
        yield http


async def remove(client, server=None, target=None, **kwargs):
    return await client.request(
        "DELETE", f"/api/v1/servers/{server or uuid4()}/roles/{target or uuid4()}", **kwargs
    )


async def test_empty_204_delegates_typed_targets_revision_and_dependency_actor(client):
    server, actor, target = uuid4(), uuid4(), uuid4()
    with patch(SERVICE, new_callable=AsyncMock, return_value=None) as service:
        response = await remove(
            client,
            server,
            target,
            json={"version": 7},
            headers={"X-Discordia-User-Id": str(actor)},
        )
    assert response.status_code == 204 and response.content == b""
    assert response.headers["Cache-Control"] == "no-store"
    request = service.await_args.args[4]
    assert isinstance(request, DeleteRoleRequest) and request.version == 7
    service.assert_awaited_once_with(ANY, actor, server, target, request)


async def test_response_waits_for_service_transaction_completion(client):
    entered, committed = asyncio.Event(), asyncio.Event()

    async def service(*args):
        entered.set()
        await asyncio.wait_for(committed.wait(), timeout=5)

    with patch(SERVICE, service):
        task = asyncio.create_task(
            remove(client, json={"version": 1}, headers={"X-Discordia-User-Id": str(uuid4())})
        )
        try:
            await asyncio.wait_for(entered.wait(), timeout=5)
            assert not task.done()
            committed.set()
            response = await asyncio.wait_for(task, timeout=5)
        finally:
            committed.set()
            if not task.done():
                task.cancel()
            await asyncio.gather(task, return_exceptions=True)
    assert response.status_code == 204


@pytest.mark.parametrize(
    "status,detail",
    [
        (403, "Missing required permission"),
        (404, "Server not found"),
        (404, "Role not found"),
        (409, "Role version conflict"),
        (409, "Default role cannot be deleted"),
    ],
)
async def test_domain_outcomes_remain_exact_and_noncacheable(client, status, detail):
    with patch(SERVICE, new_callable=AsyncMock, side_effect=HTTPException(status, detail)):
        response = await remove(
            client, json={"version": 1}, headers={"X-Discordia-User-Id": str(uuid4())}
        )
    assert response.status_code == status and response.json() == {"detail": detail}
    assert response.headers["Cache-Control"] == "no-store"


@pytest.mark.parametrize("server,target", [("wrong", None), (None, "wrong"), ("wrong", "wrong")])
@pytest.mark.parametrize("identity,status", [(None, 422), ("wrong", 401), ("valid", 422)])
async def test_malformed_path_and_identity_errors_do_not_cache_or_delegate(
    client, server, target, identity, status
):
    headers = (
        {}
        if identity is None
        else {"X-Discordia-User-Id": str(uuid4()) if identity == "valid" else identity}
    )
    with patch(SERVICE, new_callable=AsyncMock) as service:
        response = await remove(client, server, target, json={"version": 1}, headers=headers)
    assert response.status_code == status and response.headers["Cache-Control"] == "no-store"
    service.assert_not_awaited()


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"version": None},
        {"version": True},
        {"version": 1.0},
        {"version": "1"},
        {"version": 0},
        {"version": -1},
        {"version": 2**63},
        {"version": 1, "actor_id": str(uuid4())},
        [],
    ],
)
async def test_invalid_body_is_safe_422_without_service_call(client, body):
    with patch(SERVICE, new_callable=AsyncMock) as service:
        response = await remove(client, json=body, headers={"X-Discordia-User-Id": str(uuid4())})
    assert response.status_code == 422 and response.headers["Cache-Control"] == "no-store"
    assert "Traceback" not in response.text
    service.assert_not_awaited()


@pytest.mark.parametrize("content,query", [(None, ""), (None, "?version=1"), (b'{"version":', "")])
async def test_query_cannot_replace_required_body_and_json_must_parse(client, content, query):
    with patch(SERVICE, new_callable=AsyncMock) as service:
        response = await client.request(
            "DELETE",
            f"/api/v1/servers/{uuid4()}/roles/{uuid4()}{query}",
            content=content,
            headers={"Content-Type": "application/json", "X-Discordia-User-Id": str(uuid4())},
        )
    assert response.status_code == 422 and response.headers["Cache-Control"] == "no-store"
    service.assert_not_awaited()


async def test_direct_ingress_keeps_existing_gateway_error(client):
    with patch(SERVICE, new_callable=AsyncMock) as service:
        response = await remove(
            client,
            json={"version": 1},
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
    service.assert_not_awaited()


@pytest.mark.parametrize("identity,status", [(None, 422), ("wrong", 401)])
async def test_identity_failures_on_valid_resource_path_are_noncacheable(client, identity, status):
    with patch(SERVICE, new_callable=AsyncMock) as service:
        response = await remove(
            client,
            json={"version": 1},
            headers={} if identity is None else {"X-Discordia-User-Id": identity},
        )
    assert response.status_code == status and response.headers["Cache-Control"] == "no-store"
    service.assert_not_awaited()


async def test_error_cache_classification_does_not_expand_to_unrelated_paths(client):
    # Navigation GET errors are scoped; an unsupported mutation is not.
    response = await client.post(
        "/api/v1/servers/not-a-uuid", headers={"X-Discordia-User-Id": str(uuid4())}
    )
    assert response.status_code == 405 and "Cache-Control" not in response.headers
    response = await client.get(
        f"/api/v1/servers/{uuid4()}/roles/{uuid4()}/unrelated",
        headers={"X-Discordia-User-Id": str(uuid4())},
    )
    assert response.status_code == 404 and "Cache-Control" not in response.headers


def test_openapi_describes_only_required_version_body_and_empty_success(settings):
    document = create_app(settings=settings).openapi()
    operation = document["paths"]["/api/v1/servers/{server_id}/roles/{role_id}"]["delete"]
    assert {"204", "403", "404", "409", "422"} <= set(operation["responses"])
    assert "content" not in operation["responses"]["204"]
    assert operation["requestBody"]["required"] is True
    schema = operation["requestBody"]["content"]["application/json"]["schema"]
    assert schema["$ref"].endswith("/DeleteRoleRequest")
    shape = document["components"]["schemas"]["DeleteRoleRequest"]
    assert shape["required"] == ["version"] and set(shape["properties"]) == {"version"}
    assert shape["additionalProperties"] is False
    version = shape["properties"]["version"]
    assert version["type"] == "integer" and version["exclusiveMinimum"] == 0
    assert version["maximum"] == 2**63 - 1
