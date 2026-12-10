"""HTTP tests for the member-scoped server navigation endpoint."""

from datetime import UTC, datetime
from unittest.mock import ANY, AsyncMock, patch
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from fastapi import HTTPException
from httpx import ASGITransport, AsyncClient

from app.core.factory import create_app
from app.db.session import get_session
from app.modules.community.schemas import (
    NavigationCategoryResponse,
    NavigationChannelResponse,
    NavigationServerResponse,
    ServerListResponse,
    ServerNavigationResponse,
)


@pytest_asyncio.fixture
async def client() -> AsyncClient:
    """HTTP client with a database dependency that is not used by mocked services."""
    app = create_app()

    async def fake_session():
        yield AsyncMock()

    app.dependency_overrides[get_session] = fake_session
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as async_client:
        yield async_client


def _navigation_response(server_id: UUID) -> ServerNavigationResponse:
    """Build a representative member-visible navigation response."""
    category_id = uuid4()
    return ServerNavigationResponse(
        server=NavigationServerResponse(
            id=server_id,
            name="Study Group",
            icon_url="https://cdn.example.com/study-group.png",
            banner_url=None,
            settings_version="1",
            owner_membership_id=uuid4(),
        ),
        order_version="4",
        categories=[
            NavigationCategoryResponse(id=category_id, name="Study Rooms", position=0),
            NavigationCategoryResponse(id=uuid4(), name="Voice", position=1),
        ],
        channels=[
            NavigationChannelResponse(
                id=uuid4(),
                category_id=category_id,
                name="general",
                kind="text",
                topic="General discussion",
                position=0,
                version=2,
                can_send_messages=True,
            ),
            NavigationChannelResponse(
                id=uuid4(),
                category_id=None,
                name="lounge",
                kind="voice",
                topic="",
                position=1,
                version=1,
                can_send_messages=False,
            ),
        ],
        can_delete_channels=True,
        can_manage_messages=False,
        can_ban_members=False,
        can_manage_server_settings=False,
    )


class TestGetServerNavigation:
    """Verify HTTP transport behavior without a real database."""

    @patch(
        "app.modules.community.router.get_server_navigation",
        new_callable=AsyncMock,
    )
    async def test_returns_navigation_for_an_authenticated_member(
        self,
        mock_get_navigation: AsyncMock,
        client: AsyncClient,
    ) -> None:
        server_id = uuid4()
        user_id = uuid4()
        mock_get_navigation.return_value = _navigation_response(server_id)

        response = await client.get(
            f"/api/v1/servers/{server_id}",
            headers={"X-Discordia-User-Id": str(user_id)},
        )

        assert response.status_code == 200
        assert response.headers["cache-control"] == "no-store"
        assert response.json()["can_manage_messages"] is False
        assert response.json()["can_ban_members"] is False
        assert response.json()["server"]["owner_membership_id"] == str(
            mock_get_navigation.return_value.server.owner_membership_id
        )
        assert response.json() == mock_get_navigation.return_value.model_dump(mode="json")
        assert response.json()["categories"][0]["name"] == "Study Rooms"
        assert response.json()["channels"][0]["category_id"] == str(
            mock_get_navigation.return_value.categories[0].id
        )
        assert response.json()["channels"][1]["category_id"] is None
        assert [item["can_send_messages"] for item in response.json()["channels"]] == [
            True,
            False,
        ]
        assert response.json()["mute_expires_at"] is None
        mock_get_navigation.assert_awaited_once_with(ANY, user_id, server_id)

    @patch(
        "app.modules.community.router.get_server_navigation",
        new_callable=AsyncMock,
    )
    async def test_serializes_the_mute_deadline_as_a_utc_instant(
        self,
        mock_get_navigation: AsyncMock,
        client: AsyncClient,
    ) -> None:
        server_id = uuid4()
        mock_get_navigation.return_value = _navigation_response(server_id).model_copy(
            update={"mute_expires_at": datetime(2026, 12, 3, 18, 30, tzinfo=UTC)}
        )

        response = await client.get(
            f"/api/v1/servers/{server_id}",
            headers={"X-Discordia-User-Id": str(uuid4())},
        )

        assert response.status_code == 200
        assert response.json()["mute_expires_at"] == "2026-12-03T18:30:00Z"

    @patch(
        "app.modules.community.router.get_server_navigation",
        new_callable=AsyncMock,
    )
    async def test_rejects_an_invalid_server_identifier(
        self,
        mock_get_navigation: AsyncMock,
        client: AsyncClient,
    ) -> None:
        response = await client.get(
            "/api/v1/servers/not-a-uuid",
            headers={"X-Discordia-User-Id": str(uuid4())},
        )

        assert response.status_code == 422
        assert response.headers["Cache-Control"] == "no-store"
        mock_get_navigation.assert_not_awaited()

    @patch(
        "app.modules.community.router.get_server_navigation",
        new_callable=AsyncMock,
    )
    async def test_requires_the_gateway_identity_header(
        self,
        mock_get_navigation: AsyncMock,
        client: AsyncClient,
    ) -> None:
        response = await client.get(f"/api/v1/servers/{uuid4()}")

        assert response.status_code == 422
        assert response.headers["Cache-Control"] == "no-store"
        mock_get_navigation.assert_not_awaited()


@pytest.mark.parametrize("status", [401, 403, 404])
async def test_navigation_expected_errors_are_noncacheable(client, status):
    with patch(
        "app.modules.community.router.get_server_navigation",
        side_effect=HTTPException(status_code=status, detail="Server not found"),
    ):
        response = await client.get(
            f"/api/v1/servers/{uuid4()}", headers={"X-Discordia-User-Id": str(uuid4())}
        )
    assert response.status_code == status
    assert response.headers["Cache-Control"] == "no-store"


class TestListMemberServers:
    """Keep list transport authenticated, bounded, and private to the caller."""

    @patch("app.modules.community.router.list_member_servers", new_callable=AsyncMock)
    async def test_returns_a_page_without_cache(
        self, mock_list: AsyncMock, client: AsyncClient
    ) -> None:
        user_id = uuid4()
        server = NavigationServerResponse(
            id=uuid4(),
            name="Study Group",
            icon_url=None,
            banner_url=None,
            settings_version="1",
            owner_membership_id=uuid4(),
        )
        mock_list.return_value = ServerListResponse(servers=[server], next_cursor=None)

        response = await client.get(
            "/api/v1/servers?limit=2", headers={"X-Discordia-User-Id": str(user_id)}
        )

        assert response.status_code == 200
        assert response.headers["Cache-Control"] == "no-store"
        assert response.json() == mock_list.return_value.model_dump(mode="json")
        assert response.json()["servers"][0]["owner_membership_id"] == str(
            server.owner_membership_id
        )
        mock_list.assert_awaited_once_with(ANY, user_id, 2, None)

    @patch("app.modules.community.router.list_member_servers", new_callable=AsyncMock)
    async def test_rejects_missing_identity_or_invalid_limit(
        self, mock_list: AsyncMock, client: AsyncClient
    ) -> None:
        assert (await client.get("/api/v1/servers")).status_code == 422
        assert (
            await client.get(
                "/api/v1/servers?limit=101",
                headers={"X-Discordia-User-Id": str(uuid4())},
            )
        ).status_code == 422
        mock_list.assert_not_awaited()
