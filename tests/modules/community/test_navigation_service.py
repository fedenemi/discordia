"""Unit tests for member-scoped server navigation decisions."""

from datetime import UTC, datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.modules.community.access_repository import NavigationSendAccess
from app.modules.community.service import get_server_navigation, list_member_servers


@pytest.fixture(autouse=True)
def send_access():
    """Stand in for the send-decision statement; no channel is writable by default."""
    with patch(
        "app.modules.community.service.find_navigation_send_access",
        new=AsyncMock(return_value=NavigationSendAccess(frozenset(), None)),
    ) as mock:
        yield mock


def _navigation_server(server_id):
    return SimpleNamespace(
        id=server_id,
        name="Study Group",
        icon_url=None,
        banner_url=None,
        settings_version=1,
        owner_membership_id=uuid4(),
        order_version=1,
    )


def _navigation_channel(kind="text"):
    return SimpleNamespace(
        id=uuid4(), category_id=None, name=kind, kind=kind, topic="", position=0, version=1
    )


class TestNavigationSendHints:
    """The send hint and mute deadline are copied from the shared decision read."""

    @patch("app.modules.community.repository.get_effective_permissions")
    @patch("app.modules.community.repository.find_visible_navigation_channels")
    @patch("app.modules.community.repository.find_categories_by_server", return_value=[])
    @patch("app.modules.community.repository.find_server_for_member")
    async def test_marks_only_the_channels_the_decision_allows(
        self,
        mock_find_server: AsyncMock,
        mock_find_categories: AsyncMock,
        mock_find_channels: AsyncMock,
        mock_permissions: AsyncMock,
        send_access: AsyncMock,
    ) -> None:
        session, user_id, server_id = AsyncMock(), uuid4(), uuid4()
        writable, read_only, voice = (
            _navigation_channel(),
            _navigation_channel(),
            _navigation_channel("voice"),
        )
        mock_find_server.return_value = _navigation_server(server_id)
        mock_find_channels.return_value = [writable, read_only, voice]
        # Owner status must not override the decision: the hint is never re-derived.
        mock_permissions.return_value = (True, {"administrator"})
        send_access.return_value = NavigationSendAccess(frozenset({writable.id}), None)

        navigation = await get_server_navigation(session, user_id, server_id)

        assert [channel.can_send_messages for channel in navigation.channels] == [
            True,
            False,
            False,
        ]
        assert navigation.mute_expires_at is None
        send_access.assert_awaited_once_with(session, user_id, server_id)

    @patch("app.modules.community.repository.get_effective_permissions")
    @patch("app.modules.community.repository.find_visible_navigation_channels")
    @patch("app.modules.community.repository.find_categories_by_server", return_value=[])
    @patch("app.modules.community.repository.find_server_for_member")
    async def test_reports_the_mute_deadline_in_utc_while_nothing_is_writable(
        self,
        mock_find_server: AsyncMock,
        mock_find_categories: AsyncMock,
        mock_find_channels: AsyncMock,
        mock_permissions: AsyncMock,
        send_access: AsyncMock,
    ) -> None:
        server_id = uuid4()
        deadline = datetime(2026, 12, 3, 15, 30, tzinfo=timezone(timedelta(hours=-3)))
        mock_find_server.return_value = _navigation_server(server_id)
        mock_find_channels.return_value = [_navigation_channel()]
        mock_permissions.return_value = (False, {"view_channels", "send_messages"})
        send_access.return_value = NavigationSendAccess(frozenset(), deadline)

        navigation = await get_server_navigation(AsyncMock(), uuid4(), server_id)

        assert navigation.channels[0].can_send_messages is False
        assert navigation.mute_expires_at == deadline
        assert navigation.mute_expires_at.tzinfo is UTC
        assert navigation.model_dump(mode="json")["mute_expires_at"] == "2026-12-03T18:30:00Z"

    @patch("app.modules.community.repository.find_server_for_member", return_value=None)
    async def test_an_outsider_never_reaches_the_send_decision(
        self, mock_find_server: AsyncMock, send_access: AsyncMock
    ) -> None:
        with pytest.raises(HTTPException):
            await get_server_navigation(AsyncMock(), uuid4(), uuid4())

        send_access.assert_not_awaited()


class TestGetServerNavigation:
    """Verify the service only returns navigation data to current members."""

    @patch("app.modules.community.repository.get_effective_permissions")
    @patch("app.modules.community.repository.find_visible_navigation_channels")
    @patch("app.modules.community.repository.find_categories_by_server")
    @patch("app.modules.community.repository.find_server_for_member")
    async def test_returns_navigation_data_for_a_member(
        self,
        mock_find_server: AsyncMock,
        mock_find_categories: AsyncMock,
        mock_find_channels: AsyncMock,
        mock_permissions: AsyncMock,
    ) -> None:
        session = AsyncMock()
        user_id = uuid4()
        server_id = uuid4()
        category_id = uuid4()
        channel_id = uuid4()
        mock_find_server.return_value = SimpleNamespace(
            id=server_id,
            name="Study Group",
            icon_url="https://cdn.example.com/study-group.png",
            banner_url=None,
            settings_version=1,
            owner_membership_id=uuid4(),
            order_version=7,
        )
        mock_find_categories.return_value = [
            SimpleNamespace(id=category_id, name="Study Rooms", position=0),
            SimpleNamespace(id=uuid4(), name="Voice", position=1),
        ]
        mock_find_channels.return_value = [
            SimpleNamespace(
                id=channel_id,
                category_id=category_id,
                name="general",
                kind="text",
                topic="General discussion",
                position=2,
                version=3,
            )
        ]
        mock_permissions.return_value = (False, {"manage_channels", "view_channels"})

        navigation = await get_server_navigation(session, user_id, server_id)

        assert navigation.server.id == server_id
        assert navigation.server.name == "Study Group"
        assert navigation.server.icon_url == "https://cdn.example.com/study-group.png"
        assert (
            navigation.server.owner_membership_id
            == mock_find_server.return_value.owner_membership_id
        )
        assert navigation.order_version == "7"
        assert [category.name for category in navigation.categories] == ["Study Rooms", "Voice"]
        assert navigation.channels[0].id == channel_id
        assert navigation.channels[0].category_id == category_id
        assert navigation.channels[0].name == "general"
        assert navigation.channels[0].kind == "text"
        assert navigation.channels[0].topic == "General discussion"
        assert navigation.channels[0].position == 2
        assert navigation.channels[0].version == 3
        assert navigation.can_delete_channels is True
        assert navigation.can_manage_messages is False
        mock_find_server.assert_awaited_once_with(session, user_id, server_id)
        mock_find_categories.assert_awaited_once_with(session, server_id)
        mock_find_channels.assert_awaited_once_with(session, user_id, server_id)
        mock_permissions.assert_awaited_once_with(session, server_id, user_id)

    @pytest.mark.parametrize(
        ("is_owner", "permissions", "expected"),
        [
            (True, set(), True),
            (False, {"administrator"}, True),
            (False, {"create_invites"}, False),
        ],
    )
    @patch("app.modules.community.repository.get_effective_permissions")
    @patch("app.modules.community.repository.find_visible_navigation_channels", return_value=[])
    @patch("app.modules.community.repository.find_categories_by_server", return_value=[])
    @patch("app.modules.community.repository.find_server_for_member")
    async def test_projects_the_current_delete_permission(
        self,
        mock_find_server: AsyncMock,
        mock_find_categories: AsyncMock,
        mock_find_channels: AsyncMock,
        mock_permissions: AsyncMock,
        is_owner: bool,
        permissions: set[str],
        expected: bool,
    ) -> None:
        server_id = uuid4()
        mock_find_server.return_value = SimpleNamespace(
            id=server_id,
            name="Study Group",
            icon_url=None,
            banner_url=None,
            settings_version=1,
            owner_membership_id=uuid4(),
            order_version=1,
        )
        mock_permissions.return_value = (is_owner, permissions)

        navigation = await get_server_navigation(AsyncMock(), uuid4(), server_id)

        assert navigation.can_delete_channels is expected

    @pytest.mark.parametrize(
        ("is_owner", "permissions", "expected"),
        [
            (True, set(), True),
            (False, {"administrator"}, True),
            (False, {"view_channels", "manage_messages"}, True),
            (False, {"manage_messages"}, False),
            (False, {"view_channels"}, False),
            (False, {"manage_channels", "view_channels", "send_messages"}, False),
            (False, set(), False),
        ],
    )
    @patch("app.modules.community.repository.get_effective_permissions")
    @patch("app.modules.community.repository.find_visible_navigation_channels", return_value=[])
    @patch("app.modules.community.repository.find_categories_by_server", return_value=[])
    @patch("app.modules.community.repository.find_server_for_member")
    async def test_projects_message_moderation_independently_of_channel_management(
        self,
        mock_find_server: AsyncMock,
        mock_find_categories: AsyncMock,
        mock_find_channels: AsyncMock,
        mock_permissions: AsyncMock,
        is_owner: bool,
        permissions: set[str],
        expected: bool,
    ) -> None:
        server_id = uuid4()
        mock_find_server.return_value = SimpleNamespace(
            id=server_id,
            name="Study Group",
            icon_url=None,
            banner_url=None,
            settings_version=1,
            owner_membership_id=uuid4(),
            order_version=1,
        )
        mock_permissions.return_value = (is_owner, permissions)

        navigation = await get_server_navigation(AsyncMock(), uuid4(), server_id)

        assert navigation.can_manage_messages is expected
        assert navigation.can_delete_channels is (
            is_owner or bool(permissions & {"manage_channels", "administrator"})
        )

    @patch("app.modules.community.repository.get_effective_permissions")
    @patch("app.modules.community.repository.find_visible_navigation_channels")
    @patch("app.modules.community.repository.find_categories_by_server")
    @patch("app.modules.community.repository.find_server_for_member", return_value=None)
    async def test_hides_navigation_from_an_outsider(
        self,
        mock_find_server: AsyncMock,
        mock_find_categories: AsyncMock,
        mock_find_channels: AsyncMock,
        mock_permissions: AsyncMock,
    ) -> None:
        session = AsyncMock()

        with pytest.raises(HTTPException) as error:
            await get_server_navigation(session, uuid4(), uuid4())

        assert error.value.status_code == 404
        assert error.value.detail == "Server not found"
        mock_find_server.assert_awaited_once()
        mock_find_categories.assert_not_awaited()
        mock_find_channels.assert_not_awaited()
        mock_permissions.assert_not_awaited()

    @patch("app.modules.community.repository.get_effective_permissions")
    @patch("app.modules.community.repository.find_visible_navigation_channels")
    @patch("app.modules.community.repository.find_categories_by_server")
    @patch("app.modules.community.repository.find_server_for_member")
    async def test_general_channels_keep_a_null_category_id(
        self,
        mock_find_server: AsyncMock,
        mock_find_categories: AsyncMock,
        mock_find_channels: AsyncMock,
        mock_permissions: AsyncMock,
    ) -> None:
        server_id = uuid4()
        mock_find_server.return_value = SimpleNamespace(
            id=server_id,
            name="Study Group",
            icon_url=None,
            banner_url=None,
            settings_version=1,
            owner_membership_id=uuid4(),
            order_version=1,
        )
        mock_find_categories.return_value = []
        mock_find_channels.return_value = [
            SimpleNamespace(
                id=uuid4(),
                category_id=None,
                name="general",
                kind="text",
                topic="",
                position=0,
                version=1,
            )
        ]
        mock_permissions.return_value = (True, set())

        navigation = await get_server_navigation(AsyncMock(), uuid4(), server_id)

        assert navigation.channels[0].category_id is None


@pytest.mark.parametrize(
    ("is_owner", "permissions", "expected"),
    [
        (True, set(), True),
        (False, {"administrator"}, True),
        (False, {"ban_members"}, True),
        (False, {"ban_members", "view_channels"}, True),
        (False, {"manage_roles"}, False),
        (False, {"view_channels"}, False),
        (False, set(), False),
    ],
)
async def test_navigation_ban_hint_requires_no_visibility_or_role_management(
    is_owner, permissions, expected
):
    server = SimpleNamespace(
        id=uuid4(),
        name="Moderation",
        icon_url=None,
        banner_url=None,
        settings_version=1,
        owner_membership_id=uuid4(),
        order_version=1,
    )
    with (
        patch("app.modules.community.repository.find_server_for_member", return_value=server),
        patch("app.modules.community.repository.find_categories_by_server", return_value=[]),
        patch("app.modules.community.repository.find_visible_navigation_channels", return_value=[]),
        patch(
            "app.modules.community.repository.get_effective_permissions",
            return_value=(is_owner, permissions),
        ) as grants,
    ):
        navigation = await get_server_navigation(AsyncMock(), uuid4(), server.id)
    assert navigation.can_ban_members is expected
    grants.assert_awaited_once()


class TestListMemberServers:
    """A list page is derived from current memberships, not client-held IDs."""

    @patch("app.modules.community.repository.list_servers_for_member")
    async def test_returns_only_the_bounded_page_and_next_position(
        self, mock_list: AsyncMock
    ) -> None:
        session = AsyncMock()
        user_id = uuid4()
        rows = [
            (
                SimpleNamespace(
                    id=uuid4(),
                    name=f"Server {index}",
                    icon_url=None,
                    banner_url=None,
                    settings_version=1,
                    owner_membership_id=uuid4(),
                ),
                SimpleNamespace(id=uuid4()),
            )
            for index in range(3)
        ]
        mock_list.return_value = rows

        result = await list_member_servers(session, user_id, 2, None)

        assert [server.id for server in result.servers] == [rows[0][0].id, rows[1][0].id]
        assert [server.owner_membership_id for server in result.servers] == [
            rows[0][0].owner_membership_id,
            rows[1][0].owner_membership_id,
        ]
        assert result.next_cursor == rows[1][1].id
        mock_list.assert_awaited_once_with(session, user_id, 2, None)

    @patch("app.modules.community.repository.list_servers_for_member")
    @patch("app.modules.community.repository.find_list_cursor", return_value=None)
    async def test_rejects_a_foreign_or_removed_cursor(
        self, mock_find: AsyncMock, mock_list: AsyncMock
    ) -> None:
        user_id, cursor = uuid4(), uuid4()

        with pytest.raises(HTTPException) as error:
            await list_member_servers(AsyncMock(), user_id, 2, cursor)

        assert error.value.status_code == 422
        mock_find.assert_awaited_once()
        mock_list.assert_not_awaited()
