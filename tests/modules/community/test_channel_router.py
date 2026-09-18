"""HTTP tests for the channel creation endpoint."""

from datetime import UTC, datetime
from unittest.mock import ANY, AsyncMock, patch
from uuid import UUID, uuid4

import pytest_asyncio
from fastapi import HTTPException
from httpx import ASGITransport, AsyncClient

from app.core.factory import create_app
from app.db.session import get_session
from app.modules.community.schemas import ChannelDetailResponse


@pytest_asyncio.fixture
async def client() -> AsyncClient:
    """HTTP client with a stubbed database session."""
    app = create_app()

    async def fake_session():
        yield AsyncMock()

    app.dependency_overrides[get_session] = fake_session
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as async_client:
        yield async_client


def _channel_response(
    server_id: UUID,
    name: str = "general",
    kind: str = "text",
    category_id: UUID | None = None,
) -> ChannelDetailResponse:
    return ChannelDetailResponse(
        id=uuid4(),
        server_id=server_id,
        category_id=category_id,
        name=name,
        kind=kind,
        topic="General discussion",
        version=1,
        created_at=datetime.now(UTC),
    )


class TestCreateChannelEndpoint:
    """Verify HTTP transport behavior for POST /api/v1/servers/{server_id}/channels."""

    @patch(
        "app.modules.community.router.create_channel",
        new_callable=AsyncMock,
    )
    async def test_creates_channel_successfully_with_201(
        self,
        mock_create: AsyncMock,
        client: AsyncClient,
    ) -> None:
        server_id = uuid4()
        user_id = uuid4()
        mock_create.return_value = _channel_response(server_id)

        response = await client.post(
            f"/api/v1/servers/{server_id}/channels",
            json={"name": "general", "kind": "text", "topic": "General discussion"},
            headers={"X-Discordia-User-Id": str(user_id)},
        )

        assert response.status_code == 201
        assert response.json() == mock_create.return_value.model_dump(mode="json")
        mock_create.assert_awaited_once_with(ANY, user_id, server_id, ANY)

    @patch("app.modules.community.router.create_channel", new_callable=AsyncMock)
    async def test_rejects_missing_identity_header(
        self,
        mock_create: AsyncMock,
        client: AsyncClient,
    ) -> None:
        response = await client.post(
            f"/api/v1/servers/{uuid4()}/channels",
            json={"name": "general", "kind": "text"},
        )

        assert response.status_code == 422
        mock_create.assert_not_awaited()

    @patch("app.modules.community.router.create_channel", new_callable=AsyncMock)
    async def test_rejects_invalid_identity_header(
        self,
        mock_create: AsyncMock,
        client: AsyncClient,
    ) -> None:
        response = await client.post(
            f"/api/v1/servers/{uuid4()}/channels",
            json={"name": "general", "kind": "text"},
            headers={"X-Discordia-User-Id": "invalid-uuid"},
        )

        assert response.status_code == 401
        assert response.json()["detail"] == "Invalid user identity"
        mock_create.assert_not_awaited()

    @patch("app.modules.community.router.create_channel", new_callable=AsyncMock)
    async def test_rejects_invalid_server_id_format(
        self,
        mock_create: AsyncMock,
        client: AsyncClient,
    ) -> None:
        response = await client.post(
            "/api/v1/servers/not-a-uuid/channels",
            json={"name": "general", "kind": "text"},
            headers={"X-Discordia-User-Id": str(uuid4())},
        )

        assert response.status_code == 422
        mock_create.assert_not_awaited()

    @patch("app.modules.community.router.create_channel", new_callable=AsyncMock)
    async def test_rejects_invalid_channel_kind(
        self,
        mock_create: AsyncMock,
        client: AsyncClient,
    ) -> None:
        response = await client.post(
            f"/api/v1/servers/{uuid4()}/channels",
            json={"name": "general", "kind": "stage"},
            headers={"X-Discordia-User-Id": str(uuid4())},
        )

        assert response.status_code == 422
        mock_create.assert_not_awaited()

    @patch("app.modules.community.router.create_channel", new_callable=AsyncMock)
    async def test_propagates_404_not_found(
        self,
        mock_create: AsyncMock,
        client: AsyncClient,
    ) -> None:
        mock_create.side_effect = HTTPException(status_code=404, detail="Server not found")

        response = await client.post(
            f"/api/v1/servers/{uuid4()}/channels",
            json={"name": "general", "kind": "text"},
            headers={"X-Discordia-User-Id": str(uuid4())},
        )

        assert response.status_code == 404
        assert response.json()["detail"] == "Server not found"

    @patch("app.modules.community.router.create_channel", new_callable=AsyncMock)
    async def test_propagates_409_conflict(
        self,
        mock_create: AsyncMock,
        client: AsyncClient,
    ) -> None:
        mock_create.side_effect = HTTPException(
            status_code=409, detail="Channel name already exists in this scope"
        )

        response = await client.post(
            f"/api/v1/servers/{uuid4()}/channels",
            json={"name": "general", "kind": "text"},
            headers={"X-Discordia-User-Id": str(uuid4())},
        )

        assert response.status_code == 409
        assert response.json()["detail"] == "Channel name already exists in this scope"
