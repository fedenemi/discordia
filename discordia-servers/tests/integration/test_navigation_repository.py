"""PostgreSQL coverage for member-scoped server navigation reads."""

from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException
from httpx import ASGITransport, AsyncClient
from sqlalchemy import delete, insert, update
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine, AsyncSession

from app.core.factory import create_app
from app.db.session import create_session_factory, get_session
from app.modules.community.models import (
    Channel,
    Membership,
    MembershipRole,
    Role,
    RolePermission,
    Server,
)
from app.modules.community.repository import (
    create_channel,
    find_list_cursor,
    find_server_for_member,
    list_servers_for_member,
)
from app.modules.community.service import list_member_servers


async def _seed_server_with_member(
    connection: AsyncConnection,
    member_user_id: UUID | None = None,
    member_joined_at: datetime | None = None,
) -> tuple[UUID, UUID, UUID, UUID]:
    """Create one server with an owner, a member, and a navigation channel."""
    server_id = uuid4()
    owner_user_id = uuid4()
    owner_membership_id = uuid4()
    default_role_id = uuid4()
    member_user_id = member_user_id or uuid4()
    outsider_user_id = uuid4()

    await connection.execute(
        insert(Server).values(
            id=server_id,
            name="Navigation Server",
            created_by_user_id=owner_user_id,
            creation_request_id=uuid4(),
            owner_membership_id=owner_membership_id,
            default_role_id=default_role_id,
        )
    )
    await connection.execute(
        insert(Membership).values(
            id=owner_membership_id,
            server_id=server_id,
            user_id=owner_user_id,
        )
    )
    await connection.execute(
        insert(Role).values(
            id=default_role_id,
            server_id=server_id,
            name="Member",
            hierarchy_position=0,
        )
    )
    await connection.execute(
        insert(Membership).values(
            id=uuid4(),
            server_id=server_id,
            user_id=member_user_id,
            **({"joined_at": member_joined_at} if member_joined_at else {}),
        )
    )
    await connection.execute(
        insert(Channel).values(
            id=uuid4(),
            server_id=server_id,
            category_id=None,
            name="general",
            kind="text",
            position=0,
        )
    )

    return server_id, owner_user_id, member_user_id, outsider_user_id


@pytest.mark.integration
async def test_member_scoped_server_lookup_allows_members_and_hides_outsiders(
    database_connection: AsyncConnection,
) -> None:
    server_id, owner_user_id, member_user_id, outsider_user_id = await _seed_server_with_member(
        database_connection
    )

    async with AsyncSession(bind=database_connection, expire_on_commit=False) as session:
        owner_server = await find_server_for_member(session, owner_user_id, server_id)
        member_server = await find_server_for_member(session, member_user_id, server_id)
        outsider_server = await find_server_for_member(session, outsider_user_id, server_id)

    assert owner_server is not None
    assert owner_server.id == server_id
    assert member_server is not None
    assert member_server.id == server_id
    assert outsider_server is None


@pytest.mark.integration
async def test_member_list_uses_bounded_pages_and_never_includes_other_users_servers(
    database_connection: AsyncConnection,
) -> None:
    user_id = uuid4()
    joined = datetime(2026, 9, 1, tzinfo=UTC)
    server_ids = []
    for day in range(3):
        server_id, _, _, _ = await _seed_server_with_member(
            database_connection,
            member_user_id=user_id,
            member_joined_at=joined + timedelta(days=day),
        )
        server_ids.append(server_id)
    outsider_server, _, outsider_user, _ = await _seed_server_with_member(database_connection)

    async with AsyncSession(bind=database_connection, expire_on_commit=False) as session:
        first = await list_servers_for_member(session, user_id, 2, None)
        position = await find_list_cursor(session, user_id, first[1][1].id)
        second = await list_servers_for_member(session, user_id, 2, position)
        outsider_page = await list_servers_for_member(session, outsider_user, 2, None)
        foreign_cursor = await find_list_cursor(session, user_id, outsider_page[0][1].id)

    assert [server.id for server, _ in first] == server_ids[::-1]
    assert [server.id for server, _ in second] == [server_ids[0]]
    assert [server.id for server, _ in outsider_page] == [outsider_server]
    assert foreign_cursor is None


@pytest.mark.integration
async def test_member_list_breaks_join_time_ties_without_skips_or_duplicates(
    database_connection: AsyncConnection,
) -> None:
    user_id = uuid4()
    joined = datetime(2026, 9, 1, tzinfo=UTC)
    for _ in range(5):
        await _seed_server_with_member(database_connection, user_id, joined)

    async with AsyncSession(bind=database_connection, expire_on_commit=False) as session:
        ordered = await list_servers_for_member(session, user_id, 5, None)
        cursor, collected = None, []
        for expected_size in (2, 2, 1):
            page = await list_member_servers(session, user_id, 2, cursor)
            assert len(page.servers) == expected_size
            collected.extend(server.id for server in page.servers)
            cursor = page.next_cursor

    assert cursor is None
    assert len(set(collected)) == 5
    assert collected == [server.id for server, _ in ordered]
    assert [member.id for _, member in ordered] == sorted(
        (member.id for _, member in ordered), reverse=True
    )


@pytest.mark.integration
async def test_member_list_rejects_departed_cursor_even_after_rejoin(
    database_connection: AsyncConnection,
) -> None:
    user_id = uuid4()
    for _ in range(2):
        await _seed_server_with_member(database_connection, user_id)

    async with AsyncSession(bind=database_connection, expire_on_commit=False) as session:
        first = await list_member_servers(session, user_id, 1, None)
        departed_server = first.servers[0].id
        old_cursor = first.next_cursor
        assert old_cursor is not None
        await session.execute(delete(Membership).where(Membership.id == old_cursor))

        with pytest.raises(HTTPException) as departed:
            await list_member_servers(session, user_id, 1, old_cursor)
        assert departed.value.status_code == 422
        remaining = await list_member_servers(session, user_id, 2, None)
        assert departed_server not in {server.id for server in remaining.servers}

        await session.execute(
            insert(Membership).values(id=uuid4(), server_id=departed_server, user_id=user_id)
        )
        with pytest.raises(HTTPException) as rejoined:
            await list_member_servers(session, user_id, 1, old_cursor)
        assert rejoined.value.status_code == 422
        refreshed = await list_member_servers(session, user_id, 2, None)
        assert departed_server in {server.id for server in refreshed.servers}


@pytest.mark.integration
async def test_navigation_get_returns_the_topic_persisted_during_creation(
    runtime_engine: AsyncEngine,
    fixture_community_cleanup,
) -> None:
    async with runtime_engine.begin() as connection:
        server_id, owner_user_id, _, _ = await _seed_server_with_member(connection)
        fixture_community_cleanup.add(server_id)
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        channel = await create_channel(
            session,
            server_id=server_id,
            category_id=None,
            name="announcements",
            kind="text",
            topic="Release announcements",
        )

    app = create_app()

    async def database_session():
        async with factory() as session:
            yield session

    app.dependency_overrides[get_session] = database_session
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get(
            f"/api/v1/servers/{server_id}",
            headers={"X-Discordia-User-Id": str(owner_user_id)},
        )

    assert response.status_code == 200
    navigation_channel = next(
        item for item in response.json()["channels"] if item["id"] == str(channel.id)
    )
    assert navigation_channel["topic"] == "Release announcements"
    assert navigation_channel["version"] == 1


@pytest.mark.integration
async def test_category_and_channel_movement_persist_across_fresh_navigation_sessions(
    runtime_engine: AsyncEngine,
    fixture_community_cleanup,
) -> None:
    async with runtime_engine.begin() as connection:
        server_id, owner_user_id, _, _ = await _seed_server_with_member(connection)
        fixture_community_cleanup.add(server_id)
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        channel = await create_channel(
            session,
            server_id=server_id,
            category_id=None,
            name="project-room",
            kind="text",
        )

    app = create_app()

    async def fresh_database_session():
        async with factory() as session:
            yield session

    app.dependency_overrides[get_session] = fresh_database_session
    headers = {"X-Discordia-User-Id": str(owner_user_id)}
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        category_response = await client.post(
            f"/api/v1/servers/{server_id}/categories",
            json={"name": "Project Rooms"},
            headers=headers,
        )
        assert category_response.status_code == 201
        category_id = category_response.json()["id"]

        move_response = await client.patch(
            f"/api/v1/servers/{server_id}/channels/{channel.id}",
            json={"category_id": category_id, "version": 1},
            headers=headers,
        )
        assert move_response.status_code == 200
        assert move_response.json()["category_id"] == category_id

        reloaded = await client.get(
            f"/api/v1/servers/{server_id}",
            headers=headers,
        )
        assert reloaded.status_code == 200
        assert reloaded.headers["Cache-Control"] == "no-store"
        assert {item["id"] for item in reloaded.json()["categories"]} == {category_id}
        reloaded_channel = next(
            item for item in reloaded.json()["channels"] if item["id"] == str(channel.id)
        )
        assert reloaded_channel["category_id"] == category_id
        assert reloaded_channel["version"] == 2

        general_response = await client.patch(
            f"/api/v1/servers/{server_id}/channels/{channel.id}",
            json={"category_id": None, "version": 2},
            headers=headers,
        )
        assert general_response.status_code == 200
        assert general_response.json()["category_id"] is None

        reloaded_general = await client.get(
            f"/api/v1/servers/{server_id}",
            headers=headers,
        )
        general_channel = next(
            item for item in reloaded_general.json()["channels"] if item["id"] == str(channel.id)
        )
        assert general_channel["category_id"] is None
        assert general_channel["version"] == 3


@pytest.mark.integration
@pytest.mark.parametrize(
    ("permissions", "expected"),
    [
        ([], False),
        (["view_channels"], False),
        (["manage_messages"], False),
        (["view_channels", "manage_messages"], True),
        (["administrator"], True),
    ],
)
async def test_navigation_reads_committed_grants_across_assigned_roles(
    runtime_engine,
    invitation_community,
    invitation_client,
    permissions: list[str],
    expected: bool,
) -> None:
    community = invitation_community
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        for position, permission in enumerate(permissions, start=2):
            role = Role(server_id=community.server_id, name=permission, hierarchy_position=position)
            session.add(role)
            await session.flush()
            session.add(RolePermission(role_id=role.id, permission=permission))
            session.add(
                MembershipRole(
                    server_id=community.server_id,
                    membership_id=community.memberships[community.unprivileged],
                    role_id=role.id,
                )
            )

    response = await invitation_client.get(
        f"/api/v1/servers/{community.server_id}",
        headers={"X-Discordia-User-Id": str(community.unprivileged)},
    )

    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "no-store"
    assert response.json()["can_manage_messages"] is expected
    assert response.json()["can_delete_channels"] is ("administrator" in permissions)


@pytest.mark.integration
@pytest.mark.parametrize("removed", ["grant", "assignment"])
async def test_next_navigation_read_observes_committed_moderation_revocation(
    runtime_engine, invitation_community, invitation_client, removed: str
) -> None:
    community = invitation_community
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        role = Role(server_id=community.server_id, name="Moderator", hierarchy_position=2)
        session.add(role)
        await session.flush()
        session.add(RolePermission(role_id=role.id, permission="manage_messages"))
        session.add(
            MembershipRole(
                server_id=community.server_id,
                membership_id=community.memberships[community.inviter],
                role_id=role.id,
            )
        )
        role_id = role.id
    path = f"/api/v1/servers/{community.server_id}"
    headers = {"X-Discordia-User-Id": str(community.inviter)}
    before = await invitation_client.get(path, headers=headers)
    assert before.status_code == 200
    assert before.json()["can_manage_messages"] is True

    async with factory.begin() as session:
        if removed == "grant":
            await session.execute(delete(RolePermission).where(RolePermission.role_id == role_id))
        else:
            await session.execute(delete(MembershipRole).where(MembershipRole.role_id == role_id))

    after = await invitation_client.get(path, headers=headers)
    assert after.status_code == 200
    assert after.json()["can_manage_messages"] is False


@pytest.mark.integration
@pytest.mark.parametrize("actor", ["owner", "administrator"])
async def test_navigation_exposes_owner_and_administrator_moderation(
    invitation_community, invitation_client, actor: str
) -> None:
    community = invitation_community
    response = await invitation_client.get(
        f"/api/v1/servers/{community.server_id}",
        headers={"X-Discordia-User-Id": str(getattr(community, actor))},
    )
    assert response.status_code == 200
    assert response.json()["can_manage_messages"] is True


@pytest.mark.integration
@pytest.mark.parametrize("inaccessible", ["outsider", "departed", "suspended"])
async def test_navigation_does_not_expose_hints_for_inaccessible_servers(
    runtime_engine, invitation_community, invitation_client, inaccessible: str
) -> None:
    community = invitation_community
    actor = community.inviter if inaccessible != "outsider" else uuid4()
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        if inaccessible == "departed":
            await session.execute(
                delete(Membership).where(Membership.id == community.memberships[actor])
            )
        elif inaccessible == "suspended":
            await session.execute(
                update(Server)
                .where(Server.id == community.server_id)
                .values(suspended_at=datetime.now(UTC), suspended_by_user_id=community.owner)
            )
    response = await invitation_client.get(
        f"/api/v1/servers/{community.server_id}",
        headers={"X-Discordia-User-Id": str(actor)},
    )
    assert response.status_code == 404
    assert response.json() == {"detail": "Server not found"}
