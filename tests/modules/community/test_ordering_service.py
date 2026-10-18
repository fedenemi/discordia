"""Unit tests for manual navigation ordering policy and concurrency checks."""

from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.modules.community.ordering import reorder_navigation, require_channel_manager
from app.modules.community.schemas import ReorderNavigationRequest


async def test_channel_manager_is_rechecked_after_the_server_lock() -> None:
    session = AsyncMock()
    user_id, server_id = uuid4(), uuid4()
    server = SimpleNamespace(id=server_id, order_version=3)
    with (
        patch(
            "app.modules.community.ordering_repository.lock_active_server",
            new_callable=AsyncMock,
            return_value=server,
        ) as lock,
        patch(
            "app.modules.community.repository.find_server_for_member",
            new_callable=AsyncMock,
            return_value=server,
        ) as membership,
        patch(
            "app.modules.community.repository.get_effective_permissions",
            new_callable=AsyncMock,
            return_value=(False, {"manage_channels"}),
        ) as permissions,
    ):
        result = await require_channel_manager(session, user_id, server_id)

    assert result is server
    lock.assert_awaited_once_with(session, server_id)
    membership.assert_awaited_once_with(session, user_id, server_id)
    permissions.assert_awaited_once_with(session, server_id, user_id)


async def test_channel_manager_hides_nonmembers_before_grant_lookup() -> None:
    session = AsyncMock()
    server_id = uuid4()
    with (
        patch(
            "app.modules.community.ordering_repository.lock_active_server",
            new_callable=AsyncMock,
            return_value=SimpleNamespace(id=server_id, order_version=1),
        ),
        patch(
            "app.modules.community.repository.find_server_for_member",
            new_callable=AsyncMock,
            return_value=None,
        ),
        patch(
            "app.modules.community.repository.get_effective_permissions",
            new_callable=AsyncMock,
        ) as permissions,
        pytest.raises(HTTPException) as error,
    ):
        await require_channel_manager(session, uuid4(), server_id)

    assert error.value.status_code == 404
    permissions.assert_not_awaited()


async def test_stale_order_version_conflicts_before_target_lookup() -> None:
    session = AsyncMock()
    server_id = uuid4()
    request = ReorderNavigationRequest(
        resource_type="category",
        resource_id=uuid4(),
        position=0,
        order_version="3",
    )
    with (
        patch(
            "app.modules.community.ordering.require_channel_manager",
            new_callable=AsyncMock,
            return_value=SimpleNamespace(id=server_id, order_version=4),
        ),
        patch(
            "app.modules.community.ordering_repository.find_category_for_update",
            new_callable=AsyncMock,
        ) as find_category,
        pytest.raises(HTTPException) as error,
    ):
        await reorder_navigation(session, uuid4(), server_id, request)

    assert error.value.status_code == 409
    assert error.value.detail == "Navigation order version conflict"
    find_category.assert_not_awaited()
    session.commit.assert_not_awaited()


async def test_category_move_commits_the_new_revision() -> None:
    session = AsyncMock()
    server_id, category_id = uuid4(), uuid4()
    server = SimpleNamespace(id=server_id, order_version=4)
    category = SimpleNamespace(id=category_id, position=2)

    async def move(*_args) -> bool:
        server.order_version += 1
        category.position = 0
        return True

    with (
        patch(
            "app.modules.community.ordering.require_channel_manager",
            new_callable=AsyncMock,
            return_value=server,
        ),
        patch(
            "app.modules.community.ordering_repository.find_category_for_update",
            new_callable=AsyncMock,
            return_value=category,
        ),
        patch(
            "app.modules.community.ordering_repository.category_count",
            new_callable=AsyncMock,
            return_value=3,
        ),
        patch(
            "app.modules.community.ordering_repository.reorder_category",
            new_callable=AsyncMock,
            side_effect=move,
        ) as reorder,
    ):
        response = await reorder_navigation(
            session,
            uuid4(),
            server_id,
            ReorderNavigationRequest(
                resource_type="category",
                resource_id=category_id,
                position=0,
                order_version="4",
            ),
        )

    assert response.order_version == "5"
    assert response.position == 0
    reorder.assert_awaited_once_with(session, server, category, 0)
    session.commit.assert_awaited_once()


async def test_channel_can_move_to_general_and_rejects_an_out_of_range_position() -> None:
    session = AsyncMock()
    server_id, channel_id, source_category_id = uuid4(), uuid4(), uuid4()
    server = SimpleNamespace(id=server_id, order_version=8)
    channel = SimpleNamespace(
        id=channel_id,
        category_id=source_category_id,
        name="lounge",
        position=0,
        version=1,
    )
    request = ReorderNavigationRequest(
        resource_type="channel",
        resource_id=channel_id,
        category_id=None,
        position=2,
        order_version="8",
    )
    with (
        patch(
            "app.modules.community.ordering.require_channel_manager",
            new_callable=AsyncMock,
            return_value=server,
        ),
        patch(
            "app.modules.community.ordering_repository.find_channel_for_update",
            new_callable=AsyncMock,
            return_value=channel,
        ),
        patch(
            "app.modules.community.ordering_repository.channel_count",
            new_callable=AsyncMock,
            return_value=1,
        ),
        pytest.raises(HTTPException) as error,
    ):
        await reorder_navigation(session, uuid4(), server_id, request)

    assert error.value.status_code == 422
    assert error.value.detail == "Invalid navigation position"
    session.commit.assert_not_awaited()
