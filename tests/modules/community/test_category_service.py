"""Unit tests for authorized category creation."""

from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy.exc import IntegrityError

from app.modules.community.schemas import CreateCategoryRequest
from app.modules.community.service import create_category


def _category(server_id: UUID, *, name: str = "Study Rooms") -> SimpleNamespace:
    return SimpleNamespace(
        id=uuid4(),
        server_id=server_id,
        name=name,
        created_at=datetime.now(UTC),
    )


@pytest.mark.parametrize(
    ("is_owner", "permissions"),
    [
        (True, set()),
        (False, {"manage_channels"}),
        (False, {"administrator"}),
    ],
)
async def test_owner_and_channel_managers_can_create_categories(
    is_owner: bool,
    permissions: set[str],
) -> None:
    session = AsyncMock()
    user_id, server_id = uuid4(), uuid4()
    created = _category(server_id)

    with (
        patch(
            "app.modules.community.repository.find_server_for_member",
            new_callable=AsyncMock,
            return_value=SimpleNamespace(id=server_id),
        ),
        patch(
            "app.modules.community.repository.get_effective_permissions",
            new_callable=AsyncMock,
            return_value=(is_owner, permissions),
        ),
        patch(
            "app.modules.community.repository.find_category_by_name",
            new_callable=AsyncMock,
            return_value=None,
        ) as find_name,
        patch(
            "app.modules.community.repository.create_category",
            new_callable=AsyncMock,
            return_value=created,
        ) as insert_category,
    ):
        response = await create_category(
            session,
            user_id,
            server_id,
            CreateCategoryRequest(name="  Study Rooms  "),
        )

    assert response.id == created.id
    assert response.server_id == server_id
    assert response.name == "Study Rooms"
    find_name.assert_awaited_once_with(session, server_id, "Study Rooms")
    insert_category.assert_awaited_once_with(
        session,
        server_id=server_id,
        name="Study Rooms",
    )
    session.commit.assert_awaited_once()


async def test_member_without_permission_receives_403_before_name_lookup() -> None:
    session = AsyncMock()
    server_id = uuid4()

    with (
        patch(
            "app.modules.community.repository.find_server_for_member",
            new_callable=AsyncMock,
            return_value=SimpleNamespace(id=server_id),
        ),
        patch(
            "app.modules.community.repository.get_effective_permissions",
            new_callable=AsyncMock,
            return_value=(False, {"view_channels"}),
        ),
        patch(
            "app.modules.community.repository.find_category_by_name",
            new_callable=AsyncMock,
        ) as find_name,
        patch(
            "app.modules.community.repository.create_category",
            new_callable=AsyncMock,
        ) as insert_category,
        pytest.raises(HTTPException) as error,
    ):
        await create_category(
            session,
            uuid4(),
            server_id,
            CreateCategoryRequest(name="Private"),
        )

    assert error.value.status_code == 403
    assert error.value.detail == "Missing required permission"
    find_name.assert_not_awaited()
    insert_category.assert_not_awaited()


async def test_non_member_receives_404_before_permission_or_name_lookup() -> None:
    session = AsyncMock()

    with (
        patch(
            "app.modules.community.repository.find_server_for_member",
            new_callable=AsyncMock,
            return_value=None,
        ),
        patch(
            "app.modules.community.repository.get_effective_permissions",
            new_callable=AsyncMock,
        ) as permissions,
        patch(
            "app.modules.community.repository.find_category_by_name",
            new_callable=AsyncMock,
        ) as find_name,
        pytest.raises(HTTPException) as error,
    ):
        await create_category(
            session,
            uuid4(),
            uuid4(),
            CreateCategoryRequest(name="Private"),
        )

    assert error.value.status_code == 404
    assert error.value.detail == "Server not found"
    permissions.assert_not_awaited()
    find_name.assert_not_awaited()


async def test_visible_duplicate_name_returns_409_without_writing() -> None:
    session = AsyncMock()
    server_id = uuid4()

    with (
        patch(
            "app.modules.community.repository.find_server_for_member",
            new_callable=AsyncMock,
            return_value=SimpleNamespace(id=server_id),
        ),
        patch(
            "app.modules.community.repository.get_effective_permissions",
            new_callable=AsyncMock,
            return_value=(True, set()),
        ),
        patch(
            "app.modules.community.repository.find_category_by_name",
            new_callable=AsyncMock,
            return_value=_category(server_id),
        ),
        patch(
            "app.modules.community.repository.create_category",
            new_callable=AsyncMock,
        ) as insert_category,
        pytest.raises(HTTPException) as error,
    ):
        await create_category(
            session,
            uuid4(),
            server_id,
            CreateCategoryRequest(name="Study Rooms"),
        )

    assert error.value.status_code == 409
    assert error.value.detail == "Category name already exists in this server"
    insert_category.assert_not_awaited()
    session.commit.assert_not_awaited()


async def test_unique_constraint_race_returns_409_and_rolls_back() -> None:
    session = AsyncMock()
    server_id = uuid4()

    with (
        patch(
            "app.modules.community.repository.find_server_for_member",
            new_callable=AsyncMock,
            return_value=SimpleNamespace(id=server_id),
        ),
        patch(
            "app.modules.community.repository.get_effective_permissions",
            new_callable=AsyncMock,
            return_value=(False, {"manage_channels"}),
        ),
        patch(
            "app.modules.community.repository.find_category_by_name",
            new_callable=AsyncMock,
            return_value=None,
        ),
        patch(
            "app.modules.community.repository.create_category",
            new_callable=AsyncMock,
            side_effect=IntegrityError("INSERT categories", {}, Exception("unique")),
        ),
        pytest.raises(HTTPException) as error,
    ):
        await create_category(
            session,
            uuid4(),
            server_id,
            CreateCategoryRequest(name="Study Rooms"),
        )

    assert error.value.status_code == 409
    assert error.value.detail == "Category name already exists in this server"
    session.rollback.assert_awaited_once()
    session.commit.assert_not_awaited()
