"""HTTP contract tests for the manual navigation reorder endpoint."""

from unittest.mock import ANY, AsyncMock, patch
from uuid import uuid4

import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from app.core.factory import create_app
from app.db.session import get_session
from app.modules.community.schemas import ReorderNavigationResponse


@pytest_asyncio.fixture
async def client() -> AsyncClient:
    app = create_app()

    async def fake_session():
        yield AsyncMock()

    app.dependency_overrides[get_session] = fake_session
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as value:
        yield value


@patch("app.modules.community.ordering_router.reorder_navigation", new_callable=AsyncMock)
async def test_reorders_a_channel_through_the_protected_contract(
    reorder: AsyncMock, client: AsyncClient
) -> None:
    user_id, server_id, channel_id = uuid4(), uuid4(), uuid4()
    reorder.return_value = ReorderNavigationResponse(
        resource_type="channel",
        resource_id=channel_id,
        category_id=None,
        position=0,
        order_version="6",
    )

    response = await client.patch(
        f"/api/v1/servers/{server_id}/navigation-order",
        headers={"X-Discordia-User-Id": str(user_id)},
        json={
            "resource_type": "channel",
            "resource_id": str(channel_id),
            "category_id": None,
            "position": 0,
            "order_version": "5",
        },
    )

    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "no-store"
    assert response.json() == reorder.return_value.model_dump(mode="json")
    reorder.assert_awaited_once_with(ANY, user_id, server_id, ANY)


@patch("app.modules.community.ordering_router.reorder_navigation", new_callable=AsyncMock)
async def test_rejects_ambiguous_channel_group_before_the_service(
    reorder: AsyncMock, client: AsyncClient
) -> None:
    response = await client.patch(
        f"/api/v1/servers/{uuid4()}/navigation-order",
        headers={"X-Discordia-User-Id": str(uuid4())},
        json={
            "resource_type": "channel",
            "resource_id": str(uuid4()),
            "position": 0,
            "order_version": "1",
        },
    )

    assert response.status_code == 422
    reorder.assert_not_awaited()
