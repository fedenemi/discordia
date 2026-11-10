"""Current membership intersections, pagination and finite reads use real PostgreSQL."""

import asyncio
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
import pytest_asyncio
from sqlalchemy import delete, func, insert, select, text, update
from sqlalchemy.ext.asyncio import create_async_engine

from app.db.session import create_session_factory
from app.modules.community.models import CommunityOutbox, Membership, Role, Server
from app.modules.community.mutual_servers import (
    MutualServersRequestError,
    MutualServersUnavailableError,
)
from app.modules.community.mutual_servers_repository import SqlAlchemyMutualServersRepository

pytestmark = pytest.mark.integration


async def seed_community(connection, cleanup, name, users, at):
    server, owner, owner_membership, role = [uuid4() for _ in range(4)]
    cleanup.add(server)
    await connection.execute(
        insert(Server).values(
            id=server,
            name=name,
            created_by_user_id=owner,
            creation_request_id=uuid4(),
            owner_membership_id=owner_membership,
            default_role_id=role,
        )
    )
    await connection.execute(
        insert(Membership).values(id=owner_membership, server_id=server, user_id=owner)
    )
    await connection.execute(
        insert(Role).values(id=role, server_id=server, name="Member", hierarchy_position=0)
    )
    memberships = {}
    for user in users:
        memberships[user] = uuid4()
        await connection.execute(
            insert(Membership).values(
                id=memberships[user], server_id=server, user_id=user, joined_at=at
            )
        )
    return {"id": server, "memberships": memberships}


@pytest_asyncio.fixture
async def mutual_world(runtime_engine, fixture_community_cleanup):
    viewer, target, other = uuid4(), uuid4(), uuid4()
    at = datetime.now(UTC) - timedelta(days=1)
    async with runtime_engine.begin() as connection:
        shared = [
            await seed_community(connection, fixture_community_cleanup, name, [viewer, target], at)
            for name in ("Shared one", "Shared two")
        ]
        viewer_only = await seed_community(
            connection, fixture_community_cleanup, "Viewer only", [viewer], at
        )
        await seed_community(connection, fixture_community_cleanup, "Target only", [target], at)
        other_shared = await seed_community(
            connection, fixture_community_cleanup, "Other viewer", [other, target], at
        )
        suspended = await seed_community(
            connection, fixture_community_cleanup, "Suspended", [viewer, target], at
        )
        removed = await seed_community(
            connection, fixture_community_cleanup, "Deleted", [viewer, target], at
        )
        await connection.execute(
            update(Server)
            .where(Server.id == suspended["id"])
            .values(
                suspended_at=datetime.now(UTC),
                suspended_by_user_id=viewer,
                suspension_reason="Fixture",
            )
        )
        await connection.execute(
            update(Server)
            .where(Server.id == removed["id"])
            .values(
                deleted_at=datetime.now(UTC),
                deleted_by_user_id=viewer,
                owner_membership_id=None,
                default_role_id=None,
            )
        )
    return {
        "viewer": viewer,
        "target": target,
        "other": other,
        "shared": shared,
        "viewer_only": viewer_only,
        "other_shared": other_shared,
    }


async def page(engine, viewer, target, limit=25, cursor=None):
    factory = create_session_factory(engine)
    async with factory() as session:
        return await SqlAlchemyMutualServersRepository(session).page(viewer, target, limit, cursor)


async def test_only_current_pair_intersection_is_visible_without_role_requirements(
    runtime_engine, mutual_world
):
    world = mutual_world
    before = None
    async with runtime_engine.connect() as connection:
        before = await connection.scalar(select(func.count()).select_from(CommunityOutbox))
    result = await page(runtime_engine, world["viewer"], world["target"])
    assert {item.id for item in result.servers} == {row["id"] for row in world["shared"]}
    assert all(set(vars(item)) == {"id", "name", "icon_url"} for item in result.servers)
    assert result.next_cursor is None
    other = await page(runtime_engine, world["other"], world["target"])
    assert [item.id for item in other.servers] == [world["other_shared"]["id"]]
    assert not (await page(runtime_engine, world["viewer"], uuid4())).servers
    async with runtime_engine.connect() as connection:
        assert await connection.scalar(select(func.count()).select_from(CommunityOutbox)) == before


async def test_tied_membership_pages_and_unqualified_anchors(runtime_engine, mutual_world):
    world = mutual_world
    expected = sorted(
        world["shared"], key=lambda row: row["memberships"][world["viewer"]], reverse=True
    )
    first = await page(runtime_engine, world["viewer"], world["target"], 1)
    assert [row.id for row in first.servers] == [expected[0]["id"]]
    assert first.next_cursor == expected[0]["memberships"][world["viewer"]]
    second = await page(runtime_engine, world["viewer"], world["target"], 1, first.next_cursor)
    assert [row.id for row in second.servers] == [expected[1]["id"]]
    assert second.next_cursor is None
    for cursor in (
        uuid4(),
        world["viewer_only"]["memberships"][world["viewer"]],
        world["other_shared"]["memberships"][world["other"]],
    ):
        with pytest.raises(MutualServersRequestError):
            await page(runtime_engine, world["viewer"], world["target"], 25, cursor)


async def test_departure_and_rejoin_cannot_revive_an_old_membership_cursor(
    runtime_engine, mutual_world
):
    world = mutual_world
    first = await page(runtime_engine, world["viewer"], world["target"], 1)
    old = first.next_cursor
    server = first.servers[0].id
    async with runtime_engine.begin() as connection:
        await connection.execute(delete(Membership).where(Membership.id == old))
    assert server not in {
        item.id for item in (await page(runtime_engine, world["viewer"], world["target"])).servers
    }
    with pytest.raises(MutualServersRequestError):
        await page(runtime_engine, world["viewer"], world["target"], 1, old)
    replacement = uuid4()
    async with runtime_engine.begin() as connection:
        await connection.execute(
            insert(Membership).values(
                id=replacement,
                server_id=server,
                user_id=world["viewer"],
                joined_at=datetime.now(UTC),
            )
        )
    fresh = await page(runtime_engine, world["viewer"], world["target"], 1)
    assert fresh.servers[0].id == server
    assert fresh.next_cursor == replacement
    with pytest.raises(MutualServersRequestError):
        await page(runtime_engine, world["viewer"], world["target"], 1, old)


async def test_target_departure_is_reflected_on_the_next_page(runtime_engine, mutual_world):
    world = mutual_world
    first = await page(runtime_engine, world["viewer"], world["target"], 1)
    remaining = next(row for row in world["shared"] if row["id"] != first.servers[0].id)
    async with runtime_engine.begin() as connection:
        await connection.execute(
            delete(Membership).where(Membership.id == remaining["memberships"][world["target"]])
        )
    older = await page(runtime_engine, world["viewer"], world["target"], 1, first.next_cursor)
    assert older.servers == ()
    assert older.next_cursor is None


async def test_blocked_database_read_fails_with_a_safe_budget_and_recovers(
    runtime_engine, integration_database, mutual_world
):
    world = mutual_world
    migration = create_async_engine(integration_database.migration.url)
    try:
        async with migration.begin() as connection:
            await connection.execute(text("LOCK TABLE memberships IN ACCESS EXCLUSIVE MODE"))
            with pytest.raises(MutualServersUnavailableError):
                await asyncio.wait_for(
                    page(runtime_engine, world["viewer"], world["target"]), timeout=6
                )
        assert len((await page(runtime_engine, world["viewer"], world["target"])).servers) == 2
    finally:
        await migration.dispose()
