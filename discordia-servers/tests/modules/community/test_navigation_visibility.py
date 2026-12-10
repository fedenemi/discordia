"""Regression coverage for visibility without implicit default-role grants."""

from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest

from app.modules.community.access_repository import NavigationSendAccess
from app.modules.community.service import get_server_navigation


@pytest.fixture(autouse=True)
def send_access():
    """Stand in for the send-decision statement these visibility cases do not exercise."""
    with patch(
        "app.modules.community.service.find_navigation_send_access",
        new=AsyncMock(return_value=NavigationSendAccess(frozenset(), None)),
    ) as mock:
        yield mock


@pytest.mark.parametrize(
    "permissions", [set(), {"send_messages"}, {"manage_channels"}, {"ban_members"}]
)
async def test_navigation_hides_metadata_before_loading_it(permissions):
    server_id = uuid4()
    with (
        patch(
            "app.modules.community.repository.find_server_for_member",
            new=AsyncMock(
                return_value=SimpleNamespace(
                    id=server_id,
                    name="Community",
                    icon_url=None,
                    banner_url=None,
                    settings_version=1,
                    owner_membership_id=uuid4(),
                    order_version=1,
                )
            ),
        ),
        patch(
            "app.modules.community.repository.get_effective_permissions",
            new=AsyncMock(return_value=(False, permissions)),
        ),
        patch(
            "app.modules.community.repository.find_categories_by_server", new=AsyncMock()
        ) as categories,
        patch(
            "app.modules.community.repository.find_visible_navigation_channels",
            new=AsyncMock(return_value=[]),
        ) as channels,
    ):
        result = await get_server_navigation(AsyncMock(), uuid4(), server_id)
    assert result.server.id == server_id
    assert result.categories == result.channels == []
    assert result.can_delete_channels is ("manage_channels" in permissions)
    assert result.can_ban_members is ("ban_members" in permissions)
    categories.assert_not_awaited()
    channels.assert_awaited_once()


@pytest.mark.parametrize(
    "owner,permissions", [(True, set()), (False, {"administrator"}), (False, {"view_channels"})]
)
async def test_navigation_allows_current_visibility_or_bypass(owner, permissions):
    server_id, channel_id = uuid4(), uuid4()
    with (
        patch(
            "app.modules.community.repository.find_server_for_member",
            new=AsyncMock(
                return_value=SimpleNamespace(
                    id=server_id,
                    name="Community",
                    icon_url=None,
                    banner_url=None,
                    settings_version=1,
                    owner_membership_id=uuid4(),
                    order_version=1,
                )
            ),
        ),
        patch(
            "app.modules.community.repository.get_effective_permissions",
            new=AsyncMock(return_value=(owner, permissions)),
        ),
        patch(
            "app.modules.community.repository.find_categories_by_server",
            new=AsyncMock(return_value=[]),
        ),
        patch(
            "app.modules.community.repository.find_visible_navigation_channels",
            new=AsyncMock(
                return_value=[
                    SimpleNamespace(
                        id=channel_id,
                        name="general",
                        kind="text",
                        category_id=None,
                        topic="",
                        position=0,
                        version=1,
                    )
                ]
            ),
        ),
    ):
        result = await get_server_navigation(AsyncMock(), uuid4(), server_id)
    assert result.channels[0].id == channel_id
