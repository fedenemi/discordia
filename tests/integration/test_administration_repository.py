"""Verify global discovery, literal prefix search and live membership counts in PostgreSQL."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from sqlalchemy import delete, event, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.community.administration import (
    AdministrativeActor,
    InvalidServerListCursorError,
    StaffRequiredError,
    list_administrative_servers,
)
from app.modules.community.administration_repository import SqlAlchemyAdministrativeServerRepository
from app.modules.community.models import Membership, MembershipRole, Role, RolePermission, Server
from app.modules.community.repository import create_server_atomically

pytestmark = pytest.mark.integration


async def _server(session, name, created_at=None):
    created = await create_server_atomically(
        session, name=name, icon_url=None, user_id=uuid4(), request_id=uuid4()
    )
    if created_at is not None:
        await session.execute(
            update(Server).where(Server.id == created.server.id).values(created_at=created_at)
        )
    return created


async def test_staff_outside_all_servers_gets_stable_pages_and_owner_counts(database_connection):
    timestamp = datetime(2026, 10, 1, tzinfo=UTC)
    async with AsyncSession(bind=database_connection, expire_on_commit=False) as session:
        created = [await _server(session, f"Study {n}", timestamp) for n in range(4)]
        newer = await _server(session, "Newest", timestamp + timedelta(days=1))
        actor = AdministrativeActor(uuid4(), True)
        repository = SqlAlchemyAdministrativeServerRepository(session)
        ids = []
        cursor = None
        while True:
            page = await list_administrative_servers(
                repository, actor, limit=2, q="", cursor=cursor
            )
            assert len(page.servers) <= 2
            assert all(server.member_count == 1 for server in page.servers)
            ids.extend(server.id for server in page.servers)
            cursor = page.next_cursor
            if cursor is None:
                break
        assert ids == [newer.server.id] + sorted((item.server.id for item in created), reverse=True)
        assert len(set(ids)) == len(ids) == 5


async def test_count_uses_current_memberships_without_role_or_channel_multiplication(
    database_connection,
):
    async with AsyncSession(bind=database_connection, expire_on_commit=False) as session:
        created = await _server(session, "Counts")
        member = Membership(server_id=created.server.id, user_id=uuid4())
        role = Role(server_id=created.server.id, name="Admin", hierarchy_position=1)
        session.add_all([member, role])
        await session.flush()
        session.add(RolePermission(role_id=role.id, permission="administrator"))
        for role_id in (created.role.id, role.id):
            session.add(
                MembershipRole(
                    server_id=created.server.id, membership_id=member.id, role_id=role_id
                )
            )
        await session.flush()
        repository = SqlAlchemyAdministrativeServerRepository(session)
        statements = []

        def record_statement(*args):
            statements.append(args[2])

        event.listen(database_connection.sync_connection, "before_cursor_execute", record_statement)
        try:
            page = await repository.list_servers(50, "", None)
        finally:
            event.remove(
                database_connection.sync_connection, "before_cursor_execute", record_statement
            )
        assert len(statements) == 1
        assert page[0].member_count == 2
        actor = AdministrativeActor(member.user_id, False)
        with pytest.raises(StaffRequiredError):
            await list_administrative_servers(repository, actor, limit=50, q="", cursor=None)
        with pytest.raises(StaffRequiredError):
            await list_administrative_servers(
                repository,
                AdministrativeActor(created.membership.user_id, False),
                limit=50,
                q="",
                cursor=None,
            )
        await session.execute(
            delete(MembershipRole).where(MembershipRole.membership_id == member.id)
        )
        await session.execute(delete(Membership).where(Membership.id == member.id))
        assert (await repository.list_servers(50, "", None))[0].member_count == 1
        session.add(Membership(server_id=created.server.id, user_id=member.user_id))
        await session.flush()
        assert (await repository.list_servers(50, "", None))[0].member_count == 2


@pytest.mark.parametrize(
    "prefix,name",
    [
        ("dis", "Discordia"),
        ("%", "% literal"),
        ("_", "_ literal"),
        ("\\", "\\ literal"),
        ("İ", "İstanbul"),
        ("İS", "İstanbul"),
        ("İ%_\\", "İ%_\\stanbul"),
    ],
)
async def test_prefix_is_case_insensitive_and_wildcards_are_literal(
    database_connection,
    prefix,
    name,
):
    async with AsyncSession(bind=database_connection, expire_on_commit=False) as session:
        wanted = await _server(session, name)
        await _server(session, "Other Discordia")
        if prefix == "İ%_\\":
            await _server(session, "İxx\\stanbul")
        repository = SqlAlchemyAdministrativeServerRepository(session)
        page = await repository.list_servers(50, prefix, None)
        assert [item.id for item in page] == [wanted.server.id]
        assert await repository.list_servers(50, "nonexistent", None) == []
        assert await repository.find_cursor(wanted.server.id, "nonexistent") is None
        assert (await repository.find_cursor(wanted.server.id, prefix)).id == wanted.server.id


async def test_missing_or_renamed_cursor_requires_a_new_page(database_connection):
    async with AsyncSession(bind=database_connection, expire_on_commit=False) as session:
        created = await _server(session, "Study")
        repository = SqlAlchemyAdministrativeServerRepository(session)
        actor = AdministrativeActor(uuid4(), True)
        with pytest.raises(InvalidServerListCursorError):
            await list_administrative_servers(repository, actor, limit=50, q="", cursor=uuid4())
        await session.execute(
            update(Server).where(Server.id == created.server.id).values(name="Other")
        )
        with pytest.raises(InvalidServerListCursorError):
            await list_administrative_servers(
                repository, actor, limit=50, q="Study", cursor=created.server.id
            )
