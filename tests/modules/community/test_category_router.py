"""HTTP tests for category creation transport behavior."""

from datetime import UTC, datetime
from unittest.mock import ANY, AsyncMock, patch
from uuid import uuid4

import pytest_asyncio
from fastapi import HTTPException
from httpx import ASGITransport, AsyncClient

from app.core.factory import create_app
from app.db.session import get_session
from app.modules.community.schemas import CategoryDetailResponse


@pytest_asyncio.fixture
async def client() -> AsyncClient:
    app = create_app()

    async def fake_session():
        yield AsyncMock()

    app.dependency_overrides[get_session] = fake_session
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as async_client:
        yield async_client


class TestCreateCategoryEndpoint:
    """Verify status, response body, validation, and service delegation."""

    @patch("app.modules.community.router.create_category", new_callable=AsyncMock)
    async def test_returns_201_with_the_created_category(
        self, mock_create: AsyncMock, client: AsyncClient
    ) -> None:
        server_id, user_id = uuid4(), uuid4()
        mock_create.return_value = CategoryDetailResponse(
            id=uuid4(),
            server_id=server_id,
            name="Study Rooms",
            position=0,
            order_version="2",
            created_at=datetime.now(UTC),
        )

        response = await client.post(
            f"/api/v1/servers/{server_id}/categories",
            json={"name": "  Study Rooms  "},
            headers={"X-Discordia-User-Id": str(user_id)},
        )

        assert response.status_code == 201
        assert response.json() == mock_create.return_value.model_dump(mode="json")
        request = mock_create.await_args.args[3]
        assert request.name == "Study Rooms"
        mock_create.assert_awaited_once_with(ANY, user_id, server_id, request)

    @patch("app.modules.community.router.create_category", new_callable=AsyncMock)
    async def test_rejects_invalid_payload_before_delegating(
        self, mock_create: AsyncMock, client: AsyncClient
    ) -> None:
        response = await client.post(
            f"/api/v1/servers/{uuid4()}/categories",
            json={"name": "   "},
            headers={"X-Discordia-User-Id": str(uuid4())},
        )

        assert response.status_code == 422
        mock_create.assert_not_awaited()

    @patch("app.modules.community.router.create_category", new_callable=AsyncMock)
    async def test_requires_the_gateway_identity_header(
        self, mock_create: AsyncMock, client: AsyncClient
    ) -> None:
        response = await client.post(
            f"/api/v1/servers/{uuid4()}/categories",
            json={"name": "Study Rooms"},
        )

        assert response.status_code == 422
        mock_create.assert_not_awaited()

    @patch("app.modules.community.router.create_category", new_callable=AsyncMock)
    async def test_propagates_safe_domain_errors(
        self, mock_create: AsyncMock, client: AsyncClient
    ) -> None:
        url = f"/api/v1/servers/{uuid4()}/categories"
        headers = {"X-Discordia-User-Id": str(uuid4())}

        for status_code, detail in [
            (403, "Missing required permission"),
            (404, "Server not found"),
            (409, "Category name already exists in this server"),
        ]:
            mock_create.side_effect = HTTPException(status_code=status_code, detail=detail)

            response = await client.post(url, json={"name": "Study Rooms"}, headers=headers)

            assert response.status_code == status_code
            assert response.json() == {"detail": detail}
