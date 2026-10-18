"""Unit tests for channel creation business logic."""

from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy.exc import IntegrityError

from app.modules.community.schemas import CreateChannelRequest
from app.modules.community.service import create_channel


class TestCreateChannelService:
    """Verify service decisions for channel creation."""

    @pytest.fixture(autouse=True)
    def permission_lookup(self):
        with patch(
            "app.modules.community.service.require_channel_manager",
            new_callable=AsyncMock,
        ) as lookup:
            yield lookup

    @patch("app.modules.community.repository.create_channel")
    @patch("app.modules.community.repository.find_channel_by_name", return_value=None)
    @patch("app.modules.community.repository.lock_server_for_member")
    async def test_creates_channel_without_category(
        self,
        mock_find_server: AsyncMock,
        mock_find_channel: AsyncMock,
        mock_create_channel: AsyncMock,
        permission_lookup: AsyncMock,
    ) -> None:
        session = AsyncMock()
        user_id = uuid4()
        server_id = uuid4()
        channel_id = uuid4()
        now = datetime.now(UTC)

        mock_find_server.return_value = SimpleNamespace(id=server_id)
        permission_lookup.return_value = SimpleNamespace(id=server_id, order_version=2)
        mock_create_channel.return_value = SimpleNamespace(
            id=channel_id,
            server_id=server_id,
            category_id=None,
            name="announcements",
            kind="text",
            topic="Important updates",
            position=0,
            version=1,
            created_at=now,
        )

        request = CreateChannelRequest(
            name="announcements",
            kind="text",
            topic="Important updates",
        )

        response = await create_channel(session, user_id, server_id, request)

        assert response.id == channel_id
        assert response.server_id == server_id
        assert response.category_id is None
        assert response.name == "announcements"
        assert response.kind == "text"
        assert response.topic == "Important updates"
        assert response.version == 1
        assert response.created_at == now

        permission_lookup.assert_awaited_once_with(session, user_id, server_id)
        mock_find_channel.assert_awaited_once_with(session, server_id, None, "announcements")
        mock_create_channel.assert_awaited_once_with(
            session,
            server_id=server_id,
            category_id=None,
            name="announcements",
            kind="text",
            topic="Important updates",
        )
        session.commit.assert_awaited_once()

    @patch("app.modules.community.repository.create_channel")
    @patch("app.modules.community.repository.find_channel_by_name", return_value=None)
    @patch("app.modules.community.repository.find_category_by_id")
    @patch("app.modules.community.repository.lock_server_for_member")
    async def test_creates_channel_with_valid_category(
        self,
        mock_find_server: AsyncMock,
        mock_find_category: AsyncMock,
        mock_find_channel: AsyncMock,
        mock_create_channel: AsyncMock,
        permission_lookup: AsyncMock,
    ) -> None:
        session = AsyncMock()
        user_id = uuid4()
        server_id = uuid4()
        category_id = uuid4()
        channel_id = uuid4()
        now = datetime.now(UTC)

        mock_find_server.return_value = SimpleNamespace(id=server_id)
        permission_lookup.return_value = SimpleNamespace(id=server_id, order_version=2)
        mock_find_category.return_value = SimpleNamespace(id=category_id, server_id=server_id)
        mock_create_channel.return_value = SimpleNamespace(
            id=channel_id,
            server_id=server_id,
            category_id=category_id,
            name="voice-chat",
            kind="voice",
            topic="",
            position=0,
            version=1,
            created_at=now,
        )

        request = CreateChannelRequest(
            name="voice-chat",
            kind="voice",
            category_id=category_id,
        )

        response = await create_channel(session, user_id, server_id, request)

        assert response.id == channel_id
        assert response.category_id == category_id
        assert response.kind == "voice"
        permission_lookup.assert_awaited_once_with(session, user_id, server_id)
        mock_find_category.assert_awaited_once_with(session, server_id, category_id)
        mock_find_channel.assert_awaited_once_with(session, server_id, category_id, "voice-chat")
        session.commit.assert_awaited_once()

    @patch("app.modules.community.repository.lock_server_for_member", return_value=None)
    async def test_hides_server_from_non_member(
        self,
        mock_find_server: AsyncMock,
        permission_lookup: AsyncMock,
    ) -> None:
        session = AsyncMock()
        user_id = uuid4()
        server_id = uuid4()
        request = CreateChannelRequest(name="secret", kind="text")
        permission_lookup.side_effect = HTTPException(status_code=404, detail="Server not found")

        with pytest.raises(HTTPException) as exc_info:
            await create_channel(session, user_id, server_id, request)

        assert exc_info.value.status_code == 404
        assert exc_info.value.detail == "Server not found"
        permission_lookup.assert_awaited_once_with(session, user_id, server_id)
        session.commit.assert_not_awaited()

    @pytest.mark.parametrize("permission", ["manage_channels", "administrator"])
    @patch("app.modules.community.repository.create_channel")
    @patch("app.modules.community.repository.find_channel_by_name", return_value=None)
    @patch("app.modules.community.repository.lock_server_for_member")
    async def test_member_with_channel_management_grant_can_create(
        self,
        mock_find_server: AsyncMock,
        mock_find_channel: AsyncMock,
        mock_create_channel: AsyncMock,
        permission: str,
        permission_lookup: AsyncMock,
    ) -> None:
        session = AsyncMock()
        user_id, server_id = uuid4(), uuid4()
        mock_find_server.return_value = SimpleNamespace(id=server_id)
        permission_lookup.return_value = SimpleNamespace(id=server_id, order_version=2)
        mock_create_channel.return_value = SimpleNamespace(
            id=uuid4(),
            server_id=server_id,
            category_id=None,
            name="team-chat",
            kind="text",
            topic="",
            position=0,
            version=1,
            created_at=datetime.now(UTC),
        )

        response = await create_channel(
            session, user_id, server_id, CreateChannelRequest(name="team-chat", kind="text")
        )

        assert response.name == "team-chat"
        permission_lookup.assert_awaited_once_with(session, user_id, server_id)
        mock_find_channel.assert_awaited_once()
        mock_create_channel.assert_awaited_once()
        session.commit.assert_awaited_once()

    @patch("app.modules.community.repository.create_channel")
    @patch("app.modules.community.repository.find_channel_by_name", return_value=None)
    @patch("app.modules.community.repository.find_category_by_id")
    @patch("app.modules.community.repository.lock_server_for_member")
    async def test_member_without_grant_is_denied_before_channel_lookups(
        self,
        mock_find_server: AsyncMock,
        mock_find_category: AsyncMock,
        mock_find_channel: AsyncMock,
        mock_create_channel: AsyncMock,
        permission_lookup: AsyncMock,
    ) -> None:
        session = AsyncMock()
        user_id, server_id, category_id = uuid4(), uuid4(), uuid4()
        mock_find_server.return_value = SimpleNamespace(id=server_id)
        permission_lookup.side_effect = HTTPException(
            status_code=403, detail="Missing required permission"
        )
        mock_create_channel.return_value = SimpleNamespace(
            id=uuid4(),
            server_id=server_id,
            category_id=category_id,
            name="private",
            kind="voice",
            topic="",
            position=0,
            version=1,
            created_at=datetime.now(UTC),
        )

        with pytest.raises(HTTPException) as exc_info:
            await create_channel(
                session,
                user_id,
                server_id,
                CreateChannelRequest(name="private", kind="voice", category_id=category_id),
            )

        assert exc_info.value.status_code == 403
        assert exc_info.value.detail == "Missing required permission"
        permission_lookup.assert_awaited_once_with(session, user_id, server_id)
        mock_find_category.assert_not_awaited()
        mock_find_channel.assert_not_awaited()
        mock_create_channel.assert_not_awaited()
        session.commit.assert_not_awaited()

    @patch("app.modules.community.repository.find_category_by_id", return_value=None)
    @patch("app.modules.community.repository.lock_server_for_member")
    async def test_rejects_nonexistent_category(
        self,
        mock_find_server: AsyncMock,
        mock_find_category: AsyncMock,
        permission_lookup: AsyncMock,
    ) -> None:
        session = AsyncMock()
        user_id = uuid4()
        server_id = uuid4()
        category_id = uuid4()
        mock_find_server.return_value = SimpleNamespace(id=server_id)
        permission_lookup.return_value = SimpleNamespace(id=server_id, order_version=1)

        request = CreateChannelRequest(
            name="general",
            kind="text",
            category_id=category_id,
        )

        with pytest.raises(HTTPException) as exc_info:
            await create_channel(session, user_id, server_id, request)

        assert exc_info.value.status_code == 404
        assert exc_info.value.detail == "Category not found"
        mock_find_category.assert_awaited_once_with(session, server_id, category_id)
        session.commit.assert_not_awaited()

    @patch("app.modules.community.repository.find_channel_by_name")
    @patch("app.modules.community.repository.lock_server_for_member")
    async def test_rejects_duplicate_channel_name_in_scope(
        self,
        mock_find_server: AsyncMock,
        mock_find_channel: AsyncMock,
        permission_lookup: AsyncMock,
    ) -> None:
        session = AsyncMock()
        user_id = uuid4()
        server_id = uuid4()
        mock_find_server.return_value = SimpleNamespace(id=server_id)
        permission_lookup.return_value = SimpleNamespace(id=server_id, order_version=1)
        mock_find_channel.return_value = SimpleNamespace(id=uuid4(), name="general")

        request = CreateChannelRequest(name="general", kind="text")

        with pytest.raises(HTTPException) as exc_info:
            await create_channel(session, user_id, server_id, request)

        assert exc_info.value.status_code == 409
        assert exc_info.value.detail == "Channel name already exists in this scope"
        session.commit.assert_not_awaited()

    @patch("app.modules.community.repository.create_channel")
    @patch("app.modules.community.repository.find_channel_by_name", return_value=None)
    @patch("app.modules.community.repository.lock_server_for_member")
    async def test_handles_concurrent_integrity_error(
        self,
        mock_find_server: AsyncMock,
        mock_find_channel: AsyncMock,
        mock_create_channel: AsyncMock,
        permission_lookup: AsyncMock,
    ) -> None:
        session = AsyncMock()
        user_id = uuid4()
        server_id = uuid4()
        mock_find_server.return_value = SimpleNamespace(id=server_id)
        permission_lookup.return_value = SimpleNamespace(id=server_id, order_version=1)
        mock_create_channel.return_value = SimpleNamespace(
            id=uuid4(),
            server_id=server_id,
            category_id=None,
            name="general",
            kind="text",
            topic="",
            position=0,
            version=1,
            created_at=datetime.now(UTC),
        )
        session.commit.side_effect = IntegrityError(
            statement="INSERT INTO channels", params={}, orig=Exception("unique constraint")
        )

        request = CreateChannelRequest(name="general", kind="text")

        with pytest.raises(HTTPException) as exc_info:
            await create_channel(session, user_id, server_id, request)

        assert exc_info.value.status_code == 409
        assert exc_info.value.detail == "Channel name already exists in this scope"
        session.rollback.assert_awaited_once()
