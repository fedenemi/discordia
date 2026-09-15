"""Unit tests for member-scoped server navigation decisions."""

from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.modules.community.service import get_server_navigation


class TestGetServerNavigation:
    """Verify the service only returns navigation data to current members."""

    @patch("app.modules.community.repository.find_channels_by_server")
    @patch("app.modules.community.repository.find_server_for_member")
    async def test_returns_navigation_data_for_a_member(
        self,
        mock_find_server: AsyncMock,
        mock_find_channels: AsyncMock,
    ) -> None:
        session = AsyncMock()
        user_id = uuid4()
        server_id = uuid4()
        channel_id = uuid4()
        mock_find_server.return_value = SimpleNamespace(
            id=server_id,
            name="Study Group",
            icon_url="https://cdn.example.com/study-group.png",
        )
        mock_find_channels.return_value = [
            SimpleNamespace(id=channel_id, name="general", kind="text")
        ]

        navigation = await get_server_navigation(session, user_id, server_id)

        assert navigation.server.id == server_id
        assert navigation.server.name == "Study Group"
        assert navigation.server.icon_url == "https://cdn.example.com/study-group.png"
        assert navigation.channels[0].id == channel_id
        assert navigation.channels[0].name == "general"
        assert navigation.channels[0].kind == "text"
        mock_find_server.assert_awaited_once_with(session, user_id, server_id)
        mock_find_channels.assert_awaited_once_with(session, server_id)

    @patch("app.modules.community.repository.find_channels_by_server")
    @patch("app.modules.community.repository.find_server_for_member", return_value=None)
    async def test_hides_navigation_from_an_outsider(
        self,
        mock_find_server: AsyncMock,
        mock_find_channels: AsyncMock,
    ) -> None:
        session = AsyncMock()

        with pytest.raises(HTTPException) as error:
            await get_server_navigation(session, uuid4(), uuid4())

        assert error.value.status_code == 404
        assert error.value.detail == "Server not found"
        mock_find_server.assert_awaited_once()
        mock_find_channels.assert_not_awaited()
