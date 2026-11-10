"""Only the current viewer may discover the target's shared communities."""

from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from httpx import ASGITransport, AsyncClient

from app.core.factory import create_app
from app.modules.community.mutual_servers import (
    ListMutualServers,
    MutualServer,
    MutualServerPage,
    MutualServersRequestError,
    MutualServersUnavailableError,
)
from app.modules.community.mutual_servers_router import get_mutual_servers_service


def configured_app():
    repository = AsyncMock()
    repository.page.return_value = MutualServerPage((), None)
    service = ListMutualServers(repository)
    app = create_app()
    app.dependency_overrides[get_mutual_servers_service] = lambda: service
    return app, repository


async def test_mutual_http_uses_trusted_viewer_and_exact_minimal_fields():
    app, repository = configured_app()
    viewer, target, server_id, cursor = uuid4(), uuid4(), uuid4(), uuid4()
    repository.page.return_value = MutualServerPage(
        (MutualServer(server_id, "Shared", "https://images.test/shared.png"),), cursor
    )
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get(
            f"/api/v1/servers/mutual/{target}", headers={"X-Discordia-User-Id": str(viewer)}
        )
    assert response.status_code == 200
    assert response.json() == {
        "servers": [
            {"id": str(server_id), "name": "Shared", "icon_url": "https://images.test/shared.png"}
        ],
        "next_cursor": str(cursor),
    }
    assert response.headers["cache-control"] == "no-store"
    repository.page.assert_awaited_once_with(viewer, target, 25, None)


@pytest.mark.parametrize(
    "query",
    [
        "limit=0",
        "limit=51",
        "limit=bad",
        "cursor=untrusted-private-token",
        "viewer_user_id=untrusted-private-token",
    ],
)
async def test_invalid_queries_are_safe_noncacheable_and_never_choose_another_viewer(query):
    app, repository = configured_app()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get(
            f"/api/v1/servers/mutual/{uuid4()}?{query}",
            headers={"X-Discordia-User-Id": str(uuid4())},
        )
    assert response.status_code == 422
    assert response.headers["cache-control"] == "no-store"
    assert "untrusted-private-token" not in response.text
    repository.page.assert_not_awaited()


@pytest.mark.parametrize("identity,status", [(None, 422), ("invalid", 401)])
async def test_existing_trusted_header_convention_stays_authoritative(identity, status):
    app, repository = configured_app()
    headers = {} if identity is None else {"X-Discordia-User-Id": identity}
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get(f"/api/v1/servers/mutual/{uuid4()}", headers=headers)
    assert response.status_code == status
    assert response.headers["cache-control"] == "no-store"
    repository.page.assert_not_awaited()


@pytest.mark.parametrize(
    "failure,status", [(MutualServersRequestError(), 422), (MutualServersUnavailableError(), 503)]
)
async def test_unavailable_cursor_or_projection_does_not_fabricate_empty_intersection(
    failure, status
):
    app, repository = configured_app()
    repository.page.side_effect = failure
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get(
            f"/api/v1/servers/mutual/{uuid4()}", headers={"X-Discordia-User-Id": str(uuid4())}
        )
    assert response.status_code == status
    assert response.headers["cache-control"] == "no-store"
    assert "servers" not in response.json()
