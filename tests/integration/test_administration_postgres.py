"""Exercise real prefix matching, account state and keyset ordering on PostgreSQL."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from sqlalchemy import delete, insert, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.identity.administration.repository import SqlAlchemyAdministrativeUserRepository
from app.modules.identity.administration.schemas import AdminUserListQuery
from app.modules.identity.administration.service import (
    AdministrativeActor,
    InvalidUserListCursorError,
    list_administrative_users,
)
from app.modules.identity.models import Profile, User

pytestmark = pytest.mark.integration


@pytest.fixture
async def account_listing(database_connection):
    suffix = uuid4().hex
    now = datetime(2026, 10, 1, tzinfo=UTC)
    records = [
        (f"alpha-{suffix}@example.test", f"Other {suffix}", "active", now),
        (f"other-{suffix}@example.test", f"ALPHA {suffix}", "suspended", now),
        (f"older-{suffix}@example.test", f"Alpha {suffix}", "active", now - timedelta(days=1)),
        (f"a%_{suffix}@example.test", f"Percent {suffix}", "active", now),
        (f"literal-{suffix}@example.test", f"A\\{suffix}", "suspended", now),
        (f"unicode-{suffix}@example.test", f"İstanbul {suffix}", "active", now),
    ]
    rows = []
    for email, name, status, created_at in records:
        user_id = uuid4()
        await database_connection.execute(
            insert(User).values(
                id=user_id,
                email=email,
                password_hash="unused-test-only-hash",
                status=status,
                created_at=created_at,
            )
        )
        await database_connection.execute(
            insert(Profile).values(
                user_id=user_id,
                display_name=name,
            )
        )
        rows.append(
            {
                "id": user_id,
                "email": email,
                "name": name,
                "status": status,
                "created_at": created_at,
            }
        )
    async with AsyncSession(bind=database_connection) as session:
        yield SqlAlchemyAdministrativeUserRepository(session), rows


@pytest.mark.parametrize("status", [None, "active", "suspended"])
async def test_email_or_name_prefix_combines_with_status(account_listing, status):
    repository, rows = account_listing
    found = await repository.list_users(100, "ALPHA", status, None)
    expected = [row for row in rows[:3] if status is None or row["status"] == status]
    expected.sort(key=lambda row: (row["created_at"], row["id"]), reverse=True)
    assert [row.id for row in found] == [row["id"] for row in expected]
    assert [row.model_dump() for row in found] == expected
    assert await repository.list_users(100, "lpha", status, None) == []


@pytest.mark.parametrize(("prefix", "index"), [("A%_", 3), ("A\\", 4), ("İSTANBUL", 5)])
async def test_wildcards_are_literal_and_casing_uses_database(account_listing, prefix, index):
    repository, rows = account_listing
    found = await repository.list_users(100, prefix, None, None)
    assert [row.id for row in found] == [rows[index]["id"]]


async def test_live_keyset_pages_break_creation_time_ties(account_listing):
    repository, rows = account_listing
    actor = AdministrativeActor(uuid4(), True)
    first = await list_administrative_users(
        repository, actor, AdminUserListQuery(q="alpha", limit=2)
    )
    assert len(first.users) == 2
    assert first.next_cursor == first.users[-1].id
    last = await list_administrative_users(
        repository, actor, AdminUserListQuery(q="alpha", limit=2, cursor=first.next_cursor)
    )
    assert len(last.users) == 1 and last.next_cursor is None
    expected = sorted(rows[:3], key=lambda row: (row["created_at"], row["id"]), reverse=True)
    assert [row.id for row in first.users + last.users] == [row["id"] for row in expected]


@pytest.mark.parametrize("change", ["unknown", "status", "name", "deleted"])
async def test_invalid_or_changed_anchor_requires_restart(
    account_listing, database_connection, change
):
    repository, rows = account_listing
    anchor = rows[1]["id"]
    if change == "unknown":
        anchor = uuid4()
    elif change == "status":
        await database_connection.execute(
            update(User).where(User.id == anchor).values(status="active")
        )
    elif change == "name":
        await database_connection.execute(
            update(Profile).where(Profile.user_id == anchor).values(display_name="Renamed")
        )
    else:
        await database_connection.execute(delete(Profile).where(Profile.user_id == anchor))
        await database_connection.execute(delete(User).where(User.id == anchor))
    with pytest.raises(InvalidUserListCursorError):
        await list_administrative_users(
            repository,
            AdministrativeActor(uuid4(), True),
            AdminUserListQuery(q="alpha", status="suspended", cursor=anchor),
        )


async def test_whitespace_search_and_empty_results(account_listing):
    repository, rows = account_listing
    result = await list_administrative_users(
        repository, AdministrativeActor(uuid4(), True), AdminUserListQuery(q="  ")
    )
    assert {row.id for row in result.users}.issuperset({row["id"] for row in rows})
    empty = await list_administrative_users(
        repository, AdministrativeActor(uuid4(), True), AdminUserListQuery(q=uuid4().hex)
    )
    assert empty.users == [] and empty.next_cursor is None
