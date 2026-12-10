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
        position=0,
        version=1,
        order_version="2",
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
    async def test_returns_safe_403_for_member_without_permission(
        self,
        mock_create: AsyncMock,
        client: AsyncClient,
    ) -> None:
        mock_create.side_effect = HTTPException(
            status_code=403, detail="Missing required permission"
        )

        response = await client.post(
            f"/api/v1/servers/{uuid4()}/channels",
            json={"name": "private", "kind": "text"},
            headers={"X-Discordia-User-Id": str(uuid4())},
        )

        assert response.status_code == 403
        assert response.json() == {"detail": "Missing required permission"}
        mock_create.assert_awaited_once()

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


class TestUpdateChannelEndpoint:
    """Verify PATCH transport for versioned channel metadata changes."""

    @patch("app.modules.community.router.update_channel", new_callable=AsyncMock)
    async def test_updates_channel_and_returns_full_representation(
        self, mock_update: AsyncMock, client: AsyncClient
    ) -> None:
        server_id, channel_id, user_id = uuid4(), uuid4(), uuid4()
        category_id = uuid4()
        mock_update.return_value = _channel_response(
            server_id,
            name="announcements",
            category_id=category_id,
        )
        mock_update.return_value.id = channel_id
        mock_update.return_value.topic = "Important updates"
        mock_update.return_value.version = 2

        response = await client.patch(
            f"/api/v1/servers/{server_id}/channels/{channel_id}",
            json={
                "name": "Announcements",
                "topic": "Important updates",
                "category_id": str(category_id),
                "version": 1,
            },
            headers={"X-Discordia-User-Id": str(user_id)},
        )

        assert response.status_code == 200
        assert response.json() == mock_update.return_value.model_dump(mode="json")
        request = mock_update.await_args.args[4]
        assert request.name == "announcements"
        assert request.topic == "Important updates"
        assert request.category_id == category_id
        assert request.version == 1
        mock_update.assert_awaited_once_with(ANY, user_id, server_id, channel_id, request)

    @patch("app.modules.community.router.update_channel", new_callable=AsyncMock)
    async def test_accepts_category_only_null_to_move_to_general(
        self, mock_update: AsyncMock, client: AsyncClient
    ) -> None:
        server_id, channel_id, user_id = uuid4(), uuid4(), uuid4()
        mock_update.return_value = _channel_response(server_id, category_id=None)
        mock_update.return_value.id = channel_id
        mock_update.return_value.version = 2

        response = await client.patch(
            f"/api/v1/servers/{server_id}/channels/{channel_id}",
            json={"category_id": None, "version": 1},
            headers={"X-Discordia-User-Id": str(user_id)},
        )

        assert response.status_code == 200
        assert response.json()["category_id"] is None
        request = mock_update.await_args.args[4]
        assert request.category_id is None
        assert "category_id" in request.model_fields_set

    @patch("app.modules.community.router.update_channel", new_callable=AsyncMock)
    async def test_requires_identity_and_at_least_one_change(
        self, mock_update: AsyncMock, client: AsyncClient
    ) -> None:
        server_id, channel_id = uuid4(), uuid4()

        missing_identity = await client.patch(
            f"/api/v1/servers/{server_id}/channels/{channel_id}",
            json={"topic": "Updated", "version": 1},
        )
        empty_change = await client.patch(
            f"/api/v1/servers/{server_id}/channels/{channel_id}",
            json={"version": 1},
            headers={"X-Discordia-User-Id": str(uuid4())},
        )

        assert missing_identity.status_code == 422
        assert empty_change.status_code == 422
        mock_update.assert_not_awaited()

    @patch("app.modules.community.router.update_channel", new_callable=AsyncMock)
    async def test_propagates_permission_not_found_and_version_conflicts(
        self, mock_update: AsyncMock, client: AsyncClient
    ) -> None:
        server_id, channel_id, user_id = uuid4(), uuid4(), uuid4()
        url = f"/api/v1/servers/{server_id}/channels/{channel_id}"
        headers = {"X-Discordia-User-Id": str(user_id)}

        for status_code, detail in [
            (403, "Missing required permission"),
            (404, "Channel not found"),
            (409, "Channel version conflict"),
        ]:
            mock_update.side_effect = HTTPException(status_code=status_code, detail=detail)
            response = await client.patch(
                url,
                json={"topic": "Updated", "version": 1},
                headers=headers,
            )
            assert response.status_code == status_code
            assert response.json()["detail"] == detail
