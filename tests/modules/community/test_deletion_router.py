"""HTTP transport tests for the channel deletion endpoint."""

from datetime import UTC, datetime
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest_asyncio
from fastapi import HTTPException
from httpx import ASGITransport, AsyncClient

from app.core.factory import create_app
from app.db.session import get_session
from app.modules.community.schemas import ChannelDeletionResponse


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


def _deletion_response(server_id, channel_id):
    return ChannelDeletionResponse(
        channel_id=channel_id,
        server_id=server_id,
        requested_at=datetime.now(UTC),
    )


class TestDeleteChannelEndpoint:
    """Verify HTTP transport behavior for DELETE /api/v1/servers/{id}/channels/{id}."""

    @patch("app.modules.community.router.delete_channel", new_callable=AsyncMock)
    async def test_deletes_channel_successfully_with_200(
        self, mock_delete: AsyncMock, client: AsyncClient
    ) -> None:
        server_id = uuid4()
        channel_id = uuid4()
        mock_delete.return_value = _deletion_response(server_id, channel_id)

        response = await client.request(
            "DELETE",
            f"/api/v1/servers/{server_id}/channels/{channel_id}",
            json={"confirm_channel_name": "general"},
            headers={"X-Discordia-User-Id": str(uuid4())},
        )

        assert response.status_code == 200
        assert response.json()["channel_id"] == str(channel_id)
        mock_delete.assert_awaited_once()

    @patch("app.modules.community.router.delete_channel", new_callable=AsyncMock)
    async def test_rejects_missing_identity_header(
        self, mock_delete: AsyncMock, client: AsyncClient
    ) -> None:
        response = await client.request(
            "DELETE",
            f"/api/v1/servers/{uuid4()}/channels/{uuid4()}",
            json={"confirm_channel_name": "general"},
        )

        assert response.status_code == 422
        mock_delete.assert_not_awaited()

    @patch("app.modules.community.router.delete_channel", new_callable=AsyncMock)
    async def test_propagates_403_forbidden(
        self, mock_delete: AsyncMock, client: AsyncClient
    ) -> None:
        mock_delete.side_effect = HTTPException(
            status_code=403, detail="Missing required permission"
        )

        response = await client.request(
            "DELETE",
            f"/api/v1/servers/{uuid4()}/channels/{uuid4()}",
            json={"confirm_channel_name": "general"},
            headers={"X-Discordia-User-Id": str(uuid4())},
        )

        assert response.status_code == 403

    @patch("app.modules.community.router.delete_channel", new_callable=AsyncMock)
    async def test_propagates_404_not_found(
        self, mock_delete: AsyncMock, client: AsyncClient
    ) -> None:
        mock_delete.side_effect = HTTPException(status_code=404, detail="Server not found")

        response = await client.request(
            "DELETE",
            f"/api/v1/servers/{uuid4()}/channels/{uuid4()}",
            json={"confirm_channel_name": "general"},
            headers={"X-Discordia-User-Id": str(uuid4())},
        )

        assert response.status_code == 404

    @patch("app.modules.community.router.delete_channel", new_callable=AsyncMock)
    async def test_propagates_409_conflict(
        self, mock_delete: AsyncMock, client: AsyncClient
    ) -> None:
        mock_delete.side_effect = HTTPException(
            status_code=409, detail="Channel name confirmation does not match"
        )

        response = await client.request(
            "DELETE",
            f"/api/v1/servers/{uuid4()}/channels/{uuid4()}",
            json={"confirm_channel_name": "wrong-name"},
            headers={"X-Discordia-User-Id": str(uuid4())},
        )

        assert response.status_code == 409

    @patch("app.modules.community.router.delete_channel", new_callable=AsyncMock)
    async def test_rejects_missing_confirmation_body(
        self, mock_delete: AsyncMock, client: AsyncClient
    ) -> None:
        response = await client.request(
            "DELETE",
            f"/api/v1/servers/{uuid4()}/channels/{uuid4()}",
            json={},
            headers={"X-Discordia-User-Id": str(uuid4())},
        )

        assert response.status_code == 422
        mock_delete.assert_not_awaited()
