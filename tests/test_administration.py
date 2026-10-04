"""Verify administrative authorization, strict ingress identity and bounded HTTP pages."""

from datetime import UTC, datetime
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from app.modules.identity.administration.schemas import (
    AdminUserListQuery,
    AdminUserListResponse,
    AdminUserSummary,
)
from app.modules.identity.administration.service import (
    AdministrativeActor,
    AdministrativeUserRepository,
    InvalidUserListCursorError,
    StaffRequiredError,
    UserListPosition,
    list_administrative_users,
)


def summary():
    return AdminUserSummary(
        id=uuid4(),
        email="ada@example.test",
        name="Ada",
        status="active",
        created_at=datetime(2026, 10, 1, tzinfo=UTC),
    )


async def test_non_staff_cannot_read_accounts_or_cursor():
    repository = AsyncMock(spec=AdministrativeUserRepository)
    with pytest.raises(StaffRequiredError):
        await list_administrative_users(
            repository, AdministrativeActor(uuid4(), False), AdminUserListQuery(cursor=uuid4())
        )
    repository.find_cursor.assert_not_awaited()
    repository.list_users.assert_not_awaited()


@pytest.mark.parametrize("size", [0, 1, 2, 3])
async def test_lookahead_returns_only_page_and_last_returned_uuid(size):
    repository = AsyncMock(spec=AdministrativeUserRepository)
    rows = [summary() for _ in range(size)]
    repository.list_users.return_value = rows
    result = await list_administrative_users(
        repository, AdministrativeActor(uuid4(), True), AdminUserListQuery(limit=2)
    )
    assert result.users == rows[:2]
    assert result.next_cursor == (rows[1].id if size > 2 else None)
    repository.find_cursor.assert_not_awaited()


async def test_cursor_resolution_uses_both_filters():
    repository = AsyncMock(spec=AdministrativeUserRepository)
    cursor = uuid4()
    position = UserListPosition(cursor, datetime(2026, 10, 1, tzinfo=UTC))
    repository.find_cursor.return_value = position
    repository.list_users.return_value = []
    result = await list_administrative_users(
        repository,
        AdministrativeActor(uuid4(), True),
        AdminUserListQuery(q="ADA", status="suspended", cursor=cursor),
    )
    assert result == AdminUserListResponse(users=[], next_cursor=None)
    repository.find_cursor.assert_awaited_once_with(cursor, "ADA", "suspended")
    repository.list_users.assert_awaited_once_with(50, "ADA", "suspended", position)


async def test_invalid_anchor_prevents_page_read():
    repository = AsyncMock(spec=AdministrativeUserRepository)
    repository.find_cursor.return_value = None
    with pytest.raises(InvalidUserListCursorError):
        await list_administrative_users(
            repository, AdministrativeActor(uuid4(), True), AdminUserListQuery(cursor=uuid4())
        )
    repository.list_users.assert_not_awaited()
