"""Real PostgreSQL enumeration proves scoped pages, current policy and read-only state."""

from datetime import UTC, datetime
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from sqlalchemy import delete, event, update

from app.db.session import create_session_factory
from app.modules.community.models import Membership, MembershipRole, Role, RolePermission, Server
from app.modules.community.repository import create_server_atomically

pytestmark = pytest.mark.integration


def identity(actor):
    # Global staff is deliberately misleading: Servers must use community grants.
    return {"X-Discordia-User-Id": str(actor), "X-Discordia-Is-Staff": "true"}


def path(c, role):
    return f"/api/v1/servers/{c.server_id}/roles/{role}/members"


async def listing(client, c, role, actor=None, **params):
    return await client.get(path(c, role), headers=identity(actor or c.owner), params=params)


def page(result):
    assert result.status_code == 200, result.text
    assert result.headers["Cache-Control"] == "no-store"
    body = result.json()
    assert set(body) == {"members", "next_cursor"}
    assert all(set(member) == {"membership_id", "user_id"} for member in body["members"])
    return body


def denied(result, status, detail):
    assert result.status_code == status and result.json() == {"detail": detail}
    assert result.headers["Cache-Control"] == "no-store"


@pytest_asyncio.fixture
async def listing_role(runtime_engine, role_community):
    """Seed an empty role above a limited manager's ceiling, without production ID hooks."""
    c = role_community
    async with create_session_factory(runtime_engine).begin() as session:
        role = Role(server_id=c.server_id, name="Privileged listing", hierarchy_position=20)
        session.add(role)
        await session.flush()
        session.add_all(
            [
                RolePermission(role_id=role.id, permission="administrator"),
                RolePermission(role_id=role.id, permission="view_channels"),
            ]
        )
    return role.id


async def seed_members(engine, c, role_id, count):
    """Use deterministic unordered fixtures so sorting cannot accidentally follow insertion."""
    members = [(UUID(int=i + 1), UUID(int=1000 + i)) for i in range(count)]
    async with create_session_factory(engine).begin() as session:
        for membership_id, user_id in reversed(members):
            session.add(Membership(id=membership_id, server_id=c.server_id, user_id=user_id))
        await session.flush()
        session.add_all(
            MembershipRole(server_id=c.server_id, membership_id=membership_id, role_id=role_id)
            for membership_id, _ in members
        )
        session.add_all(
            MembershipRole(
                server_id=c.server_id, membership_id=membership_id, role_id=c.default_role_id
            )
            for membership_id, _ in members
        )
    return [
        {"membership_id": str(membership_id), "user_id": str(user_id)}
        for membership_id, user_id in members
    ]


@pytest.mark.parametrize("actor", ["owner", "administrator", "manager"])
async def test_authorized_read_of_higher_grant_role_does_not_mutate(
    runtime_engine, invitation_client, role_community, listing_role, role_state, actor
):
    c = role_community
    members = await seed_members(runtime_engine, c, listing_role, 3)
    before = await role_state(c.server_id)
    assert page(await listing(invitation_client, c, listing_role, getattr(c, actor))) == {
        "members": members,
        "next_cursor": None,
    }
    assert await role_state(c.server_id) == before


@pytest.mark.parametrize("actor", ["member", "named_admin", "channel_manager", "outsider"])
@pytest.mark.parametrize("target_exists", [True, False])
async def test_actor_authority_hides_role_and_invalid_cursor(
    invitation_client, role_community, listing_role, role_state, actor, target_exists
):
    c = role_community
    before = await role_state(c.server_id)
    result = await listing(
        invitation_client,
        c,
        listing_role if target_exists else uuid4(),
        getattr(c, actor),
        cursor=str(uuid4()),
    )
    denied(
        result,
        404 if actor == "outsider" else 403,
        "Server not found" if actor == "outsider" else "Missing required permission",
    )
    assert await role_state(c.server_id) == before


@pytest.mark.parametrize("state", ["missing", "suspended"])
async def test_active_server_precedes_target_and_anchor(
    runtime_engine, invitation_client, role_community, listing_role, role_state, state
):
    c = role_community
    if state == "suspended":
        async with create_session_factory(runtime_engine).begin() as session:
            await session.execute(
                update(Server)
                .where(Server.id == c.server_id)
                .values(suspended_at=datetime.now(UTC), suspended_by_user_id=uuid4())
            )
    before = await role_state(c.server_id)
    server_id = uuid4() if state == "missing" else c.server_id
    result = await invitation_client.get(
        f"/api/v1/servers/{server_id}/roles/{listing_role}/members?cursor={uuid4()}",
        headers=identity(c.owner),
    )
    denied(result, 404, "Server not found")
    assert await role_state(c.server_id) == before


async def test_scoped_role_hides_cursor_and_excludes_foreign_assignments(
    runtime_engine,
    invitation_client,
    role_community,
    listing_role,
    fixture_community_cleanup,
    role_state,
):
    c = role_community
    async with create_session_factory(runtime_engine).begin() as session:
        foreign = await create_server_atomically(
            session, name="Foreign listing", icon_url=None, user_id=c.owner, request_id=uuid4()
        )
        fixture_community_cleanup.add(foreign.server.id)
    before, other_before = await role_state(c.server_id), await role_state(foreign.server.id)
    for target in (uuid4(), foreign.server.default_role_id):
        denied(
            await listing(invitation_client, c, target, cursor=str(uuid4())), 404, "Role not found"
        )
    assert page(await listing(invitation_client, c, listing_role)) == {
        "members": [],
        "next_cursor": None,
    }
    denied(
        await listing(
            invitation_client, c, listing_role, cursor=str(foreign.server.owner_membership_id)
        ),
        422,
        "Invalid role member list cursor",
    )
    assert await role_state(c.server_id) == before
    assert await role_state(foreign.server.id) == other_before


@pytest.mark.parametrize("count", [0, 1, 50, 100, 101])
@pytest.mark.parametrize("limit", [1, 50, 100])
async def test_sorted_bounded_pages_and_final_cursor(
    runtime_engine, invitation_client, role_community, listing_role, role_state, count, limit
):
    c = role_community
    expected = await seed_members(runtime_engine, c, listing_role, count)
    before = await role_state(c.server_id)
    collected, cursor = [], None
    for offset in range(0, max(count, 1), limit):
        params = {"limit": limit} | ({"cursor": cursor} if cursor else {})
        body = page(await listing(invitation_client, c, listing_role, **params))
        assert body["members"] == expected[offset : offset + limit]
        assert len(body["members"]) <= limit
        more = offset + limit < count
        assert body["next_cursor"] == (body["members"][-1]["membership_id"] if more else None)
        collected.extend(body["members"])
        cursor = body["next_cursor"]
    assert collected == expected
    assert len({item["membership_id"] for item in collected}) == count
    assert await role_state(c.server_id) == before


async def test_postgres_page_select_is_bounded_and_projects_only_references(
    runtime_engine, invitation_client, role_community, listing_role
):
    c = role_community
    await seed_members(runtime_engine, c, listing_role, 4)
    statements = []

    def capture(connection, cursor, statement, parameters, context, executemany):
        # Actor grants also join assignments and sort, but project permission names.
        # Capture public references, including any separate per-member identity reads.
        projection = statement.split("FROM", 1)[0]
        if "membership_roles.membership_id" in projection or "memberships.user_id" in projection:
            statements.append((statement, parameters))

    event.listen(runtime_engine.sync_engine, "before_cursor_execute", capture)
    try:
        body = page(await listing(invitation_client, c, listing_role, limit=2))
    finally:
        event.remove(runtime_engine.sync_engine, "before_cursor_execute", capture)
    assert len(body["members"]) == 2
    assert len(statements) == 1, "Expected one set-based page query without per-member reads"
    statement, parameters = statements[0]
    projection = statement.split("FROM", 1)[0]
    assert [field.strip() for field in projection.removeprefix("SELECT ").split(",")] == [
        "membership_roles.membership_id",
        "memberships.user_id",
    ]
    assert "assigned_at" not in projection and "assigned_by_user_id" not in projection
    assert "JOIN memberships" in statement and "LIMIT" in statement
    assert "ORDER BY membership_roles.membership_id" in statement
    assert parameters[-1] == 3, "PostgreSQL must fetch at most limit + 1"
    assert "FOR UPDATE" not in statement and "count(" not in statement.lower()
    assert "profile" not in statement.lower()


@pytest.mark.parametrize("kind", ["missing", "unassigned", "other-role", "departed"])
async def test_invalid_current_assignment_anchors(
    runtime_engine, invitation_client, role_community, listing_role, role_state, kind
):
    c = role_community
    anchor = uuid4()
    async with create_session_factory(runtime_engine).begin() as session:
        if kind != "missing":
            session.add(Membership(id=anchor, server_id=c.server_id, user_id=uuid4()))
            await session.flush()
        if kind in {"other-role", "departed"}:
            session.add(
                MembershipRole(
                    server_id=c.server_id,
                    membership_id=anchor,
                    role_id=c.default_role_id if kind == "other-role" else listing_role,
                )
            )
            await session.flush()
        if kind == "departed":
            await session.execute(delete(Membership).where(Membership.id == anchor))
    before = await role_state(c.server_id)
    denied(
        await listing(invitation_client, c, listing_role, cursor=str(anchor)),
        422,
        "Invalid role member list cursor",
    )
    assert await role_state(c.server_id) == before


async def test_default_selection_is_not_an_assignment_and_explicit_default_is_listed(
    runtime_engine, invitation_client, role_community, listing_role, role_state
):
    c = role_community
    result = await invitation_client.put(
        f"/api/v1/servers/{c.server_id}/default-role",
        headers=identity(c.owner),
        json={"role_id": str(listing_role)},
    )
    assert result.status_code == 200
    before = await role_state(c.server_id)
    assert page(await listing(invitation_client, c, listing_role))["members"] == []
    body = page(await listing(invitation_client, c, c.default_role_id))
    assert {item["membership_id"] for item in body["members"]} == {
        str(c.memberships[c.owner]),
        str(c.memberships[c.member]),
    }
    assert await role_state(c.server_id) == before


async def test_public_assignment_removal_and_rejoin_are_fresh_reads(
    runtime_engine, invitation_client, role_community, listing_role, role_state
):
    c = role_community
    target = c.memberships[c.member]
    assignment = f"/api/v1/servers/{c.server_id}/members/{target}/roles/{listing_role}"
    for method in ("PUT", "DELETE", "PUT"):
        response = await invitation_client.request(method, assignment, headers=identity(c.owner))
        assert response.status_code == 200
        before = await role_state(c.server_id)
        expected = (
            [{"membership_id": str(target), "user_id": str(c.member)}] if method == "PUT" else []
        )
        assert page(await listing(invitation_client, c, listing_role))["members"] == expected
        assert await role_state(c.server_id) == before
    async with create_session_factory(runtime_engine).begin() as session:
        await session.execute(delete(Membership).where(Membership.id == target))
        session.add(Membership(server_id=c.server_id, user_id=c.member))
    before = await role_state(c.server_id)
    assert page(await listing(invitation_client, c, listing_role))["members"] == []
    denied(
        await listing(invitation_client, c, listing_role, cursor=str(target)),
        422,
        "Invalid role member list cursor",
    )
    assert await role_state(c.server_id) == before


async def test_assignment_and_authority_changes_between_pages_require_fresh_checks(
    runtime_engine, invitation_client, role_community, listing_role, role_state
):
    c = role_community
    members = await seed_members(runtime_engine, c, listing_role, 3)
    first = page(await listing(invitation_client, c, listing_role, c.manager, limit=1))
    anchor = first["next_cursor"]
    assert anchor == members[0]["membership_id"]
    async with create_session_factory(runtime_engine).begin() as session:
        await session.execute(
            delete(MembershipRole).where(
                MembershipRole.membership_id == UUID(members[1]["membership_id"]),
                MembershipRole.role_id == listing_role,
            )
        )
    before = await role_state(c.server_id)
    assert page(
        await listing(invitation_client, c, listing_role, c.manager, limit=1, cursor=anchor)
    )["members"] == [members[2]]
    assert await role_state(c.server_id) == before
    async with create_session_factory(runtime_engine).begin() as session:
        await session.execute(
            delete(MembershipRole).where(
                MembershipRole.membership_id == UUID(anchor), MembershipRole.role_id == listing_role
            )
        )
    denied(
        await listing(invitation_client, c, listing_role, c.manager, cursor=anchor),
        422,
        "Invalid role member list cursor",
    )
    removal = (
        f"/api/v1/servers/{c.server_id}/members/{c.memberships[c.manager]}"
        f"/roles/{c.roles['Manager']}"
    )
    assert (await invitation_client.delete(removal, headers=identity(c.owner))).status_code == 200
    before = await role_state(c.server_id)
    denied(
        await listing(invitation_client, c, listing_role, c.manager, cursor=anchor),
        403,
        "Missing required permission",
    )
    assert await role_state(c.server_id) == before
