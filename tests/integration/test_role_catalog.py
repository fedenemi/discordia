"""Current role catalogs, policy and atomic creation through the real ASGI application."""

from datetime import UTC, datetime
from uuid import UUID, uuid4

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import GatewayIngressSettings
from app.core.factory import create_app
from app.db.session import create_session_factory
from app.modules.community.models import MembershipRole, Role, RolePermission, Server
from app.modules.community.repository import create_server_atomically

pytestmark = pytest.mark.integration
BASELINE = ["connect_voice", "create_invites", "send_messages", "speak", "view_channels"]
FIELDS = {"id", "server_id", "name", "permissions", "hierarchy_position", "version", "is_default"}


def identity(actor, *, staff=False):
    return {"X-Discordia-User-Id": str(actor), "X-Discordia-Is-Staff": str(staff).lower()}


def assert_role(role, server_id):
    assert set(role) == FIELDS
    assert str(UUID(role["id"])) == role["id"]
    assert role["server_id"] == str(server_id)
    assert type(role["version"]) is int and role["version"] > 0
    assert type(role["hierarchy_position"]) is int and role["hierarchy_position"] >= 0
    assert role["permissions"] == sorted(set(role["permissions"]))


async def test_bootstrap_catalog_is_the_complete_shared_default(
    fixture_community_cleanup, runtime_engine, invitation_client
):
    factory = create_session_factory(runtime_engine)
    owner = uuid4()
    async with factory.begin() as session:
        bootstrap = await create_server_atomically(
            session, name="Bootstrap catalog", icon_url=None, user_id=owner, request_id=uuid4()
        )
        fixture_community_cleanup.add(bootstrap.server.id)
    result = await invitation_client.get(
        f"/api/v1/servers/{bootstrap.server.id}/roles", headers=identity(owner)
    )
    assert result.status_code == 200 and result.headers["Cache-Control"] == "no-store"
    page = result.json()
    assert set(page) == {"roles", "access_version", "next_cursor"}
    assert page["access_version"] == "1" and page["next_cursor"] is None
    assert page["roles"] == [
        {
            "id": str(bootstrap.server.default_role_id),
            "server_id": str(bootstrap.server.id),
            "name": "Member",
            "permissions": BASELINE,
            "hierarchy_position": 0,
            "version": 1,
            "is_default": True,
        }
    ]


@pytest.mark.parametrize("actor_name", ["member", "named_admin"])
async def test_catalog_requires_no_management_or_baseline_grants(
    invitation_client, role_community, actor_name
):
    c = role_community
    result = await invitation_client.get(
        f"/api/v1/servers/{c.server_id}/roles", headers=identity(getattr(c, actor_name))
    )
    assert result.status_code == 200 and result.headers["Cache-Control"] == "no-store"
    assert len(result.json()["roles"]) == 7
    assert all(set(role) == FIELDS for role in result.json()["roles"])


@pytest.mark.parametrize("actor_name", ["owner", "administrator", "manager"])
async def test_authorized_create_preserves_bootstrap_and_all_access_state(
    invitation_client, role_community, role_state, actor_name
):
    c = role_community
    before = await role_state(c.server_id)
    result = await invitation_client.post(
        f"/api/v1/servers/{c.server_id}/roles",
        json={"name": "  Study  TEAM  "},
        headers=identity(getattr(c, actor_name)),
    )
    assert result.status_code == 201 and result.headers["Cache-Control"] == "no-store"
    role = result.json()
    assert_role(role, c.server_id)
    assert role["name"] == "Study  TEAM" and role["permissions"] == BASELINE
    assert role["version"] == 1 and role["is_default"] is False
    assert role["hierarchy_position"] == before["roles"][-1].hierarchy_position + 1
    after = await role_state(c.server_id)
    new_id = UUID(role["id"])
    assert new_id not in {row.id for row in before["roles"]}
    assert after["roles"][:-1] == before["roles"]
    assert after["roles"][-1] == (new_id, "Study  TEAM", role["hierarchy_position"], 1)
    new_grants = [grant.permission for grant in after["permissions"] if grant.role_id == new_id]
    retained_grants = [grant for grant in after["permissions"] if grant.role_id != new_id]
    assert new_grants == BASELINE
    assert retained_grants == before["permissions"]
    for key in ["default_role_id", "access_version", "assignments"]:
        assert after[key] == before[key]
    live = [row for row in after["outbox"] if row not in before["outbox"]]
    assert [row for row in after["outbox"] if row in before["outbox"]] == before["outbox"]
    assert [row.event_type for row in live] == ["servers.live_dispatch.v1"]
    assert live[0].payload == {
        "audience": {"kind": "server_members"},
        "event": "server.role.created",
        "server_id": str(c.server_id),
        "seq": "2",
        "data": {"role": role},
    }
    assert live[0].published_at is None and live[0].failed_at is None


async def test_owner_membership_authority_does_not_require_assigned_grants(
    runtime_engine, invitation_client, role_community
):
    c = role_community
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        await session.execute(
            delete(MembershipRole).where(MembershipRole.membership_id == c.memberships[c.owner])
        )
    result = await invitation_client.post(
        f"/api/v1/servers/{c.server_id}/roles",
        json={"name": "No grants"},
        headers=identity(c.owner),
    )
    assert result.status_code == 201 and result.json()["permissions"] == BASELINE


@pytest.mark.parametrize("actor_name", ["member", "named_admin", "channel_manager"])
async def test_names_display_position_and_global_staff_do_not_authorize_creation(
    invitation_client, role_community, role_state, actor_name
):
    c = role_community
    before = await role_state(c.server_id)
    result = await invitation_client.post(
        f"/api/v1/servers/{c.server_id}/roles",
        json={"name": "Admin"},
        headers=identity(getattr(c, actor_name), staff=True),
    )
    assert result.status_code == 403
    assert result.json() == {"detail": "Missing required permission"}
    assert result.headers["Cache-Control"] == "no-store"
    assert await role_state(c.server_id) == before


async def test_created_by_is_not_current_ownership(
    runtime_engine, invitation_client, role_community
):
    c = role_community
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        await session.execute(
            update(Server)
            .where(Server.id == c.server_id)
            .values(owner_membership_id=c.memberships[c.member])
        )
    result = await invitation_client.post(
        f"/api/v1/servers/{c.server_id}/roles",
        json={"name": "Former owner"},
        headers=identity(c.owner),
    )
    assert result.status_code == 403
    assert result.json() == {"detail": "Missing required permission"}


async def test_equal_names_including_member_create_distinct_unassigned_roles(
    invitation_client, role_community, role_state
):
    c = role_community
    before = await role_state(c.server_id)
    created = []
    for _ in range(2):
        result = await invitation_client.post(
            f"/api/v1/servers/{c.server_id}/roles",
            json={"name": "Member"},
            headers=identity(c.owner),
        )
        assert result.status_code == 201
        created.append(result.json())
    assert len({item["id"] for item in created} | {str(c.default_role_id)}) == 3
    assert [item["hierarchy_position"] for item in created] == [19, 20]
    assert all(item["is_default"] is False and item["permissions"] == BASELINE for item in created)
    after = await role_state(c.server_id)
    assert after["default_role_id"] == before["default_role_id"]
    assert after["assignments"] == before["assignments"]


@pytest.mark.parametrize("limit", [1, 50, 100])
async def test_member_pages_count_roles_not_grants_without_omissions(
    runtime_engine, invitation_client, role_community, role_state, limit
):
    c = role_community
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        for position in range(20, 125):
            role = Role(server_id=c.server_id, name="Same", hierarchy_position=position)
            session.add(role)
            await session.flush([role])
            session.add_all([RolePermission(role_id=role.id, permission=p) for p in BASELINE])
    expected = (await role_state(c.server_id))["roles"]
    url = f"/api/v1/servers/{c.server_id}/roles"
    seen, cursor = [], None
    for _ in range(len(expected) + 1):
        params = {"limit": limit}
        if cursor:
            params["cursor"] = cursor
        result = await invitation_client.get(url, params=params, headers=identity(c.member))
        assert result.status_code == 200 and result.headers["Cache-Control"] == "no-store"
        page = result.json()
        assert set(page) == {"roles", "access_version", "next_cursor"}
        assert page["access_version"] == str((await role_state(c.server_id))["access_version"])
        assert len(page["roles"]) == min(limit, len(expected) - len(seen))
        for role in page["roles"]:
            assert_role(role, c.server_id)
            assert role["is_default"] == (role["id"] == str(c.default_role_id))
        seen.extend(page["roles"])
        cursor = page["next_cursor"]
        if len(seen) < len(expected):
            assert cursor == page["roles"][-1]["id"]
        else:
            assert cursor is None
            break
    assert [item["id"] for item in seen] == [str(row.id) for row in expected]
    assert len({item["id"] for item in seen}) == len(expected)
    result = await invitation_client.get(
        url, params={"cursor": seen[-1]["id"]}, headers=identity(c.member)
    )
    assert result.status_code == 200 and result.json() == {
        "roles": [],
        "access_version": str((await role_state(c.server_id))["access_version"]),
        "next_cursor": None,
    }


async def test_default_limit_and_current_default_marker_are_not_position_or_version(
    runtime_engine, invitation_client, role_community, role_state
):
    c = role_community
    factory = create_session_factory(runtime_engine)
    before = await role_state(c.server_id)
    async with factory.begin() as session:
        await session.execute(select(Server.id).where(Server.id == c.server_id).with_for_update())
        await session.execute(
            update(Server).where(Server.id == c.server_id).values(default_role_id=c.roles["Admin"])
        )
        session.add_all(
            [
                Role(server_id=c.server_id, name="Empty", hierarchy_position=position)
                for position in range(20, 80)
            ]
        )
    result = await invitation_client.get(
        f"/api/v1/servers/{c.server_id}/roles", headers=identity(c.member)
    )
    assert result.status_code == 200
    page = result.json()
    assert len(page["roles"]) == 50 and page["next_cursor"] == page["roles"][-1]["id"]
    selected = [role for role in page["roles"] if role["is_default"]]
    assert len(selected) == 1
    assert selected[0]["id"] == str(c.roles["Admin"]) and selected[0]["hierarchy_position"] == 15
    assert selected[0]["permissions"] == [] and selected[0]["version"] == 1
    assert page["roles"][0]["is_default"] is False
    after = await role_state(c.server_id)
    assert after["roles"][: len(before["roles"])] == before["roles"]
    assert after["assignments"] == before["assignments"]


async def test_foreign_unknown_and_removed_cursors_are_identical(
    fixture_community_cleanup, runtime_engine, invitation_client, role_community
):
    c = role_community
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        other = await create_server_atomically(
            session, name="Foreign role", icon_url=None, user_id=c.owner, request_id=uuid4()
        )
        fixture_community_cleanup.add(other.server.id)
        removed_id = c.roles["Admin"]
        await session.execute(delete(MembershipRole).where(MembershipRole.role_id == removed_id))
        await session.execute(delete(Role).where(Role.id == removed_id))
    for cursor in [other.server.default_role_id, uuid4(), removed_id]:
        result = await invitation_client.get(
            f"/api/v1/servers/{c.server_id}/roles",
            params={"cursor": str(cursor)},
            headers=identity(c.member),
        )
        assert result.status_code == 422 and result.json() == {"detail": "Invalid role list cursor"}
        assert result.headers["Cache-Control"] == "no-store"


@pytest.mark.parametrize("method", ["GET", "POST"])
@pytest.mark.parametrize("state", ["missing", "nonmember", "suspended"])
async def test_server_nondiscovery_precedes_cursor_resolution(
    runtime_engine, invitation_client, role_community, role_state, method, state
):
    c = role_community
    factory = create_session_factory(runtime_engine)
    if state == "suspended":
        async with factory.begin() as session:
            await session.execute(
                update(Server)
                .where(Server.id == c.server_id)
                .values(suspended_at=datetime.now(UTC), suspended_by_user_id=uuid4())
            )
    before = await role_state(c.server_id)
    server_id = uuid4() if state == "missing" else c.server_id
    actor = c.outsider if state == "nonmember" else c.owner
    result = await invitation_client.request(
        method,
        f"/api/v1/servers/{server_id}/roles",
        params={"cursor": str(c.default_role_id)} if method == "GET" else None,
        json={"name": "Study"} if method == "POST" else None,
        headers=identity(actor),
    )
    assert result.status_code == 404 and result.json() == {"detail": "Server not found"}
    assert result.headers["Cache-Control"] == "no-store"
    assert await role_state(c.server_id) == before


@pytest.mark.parametrize("stage", ["flush", "commit"])
async def test_persistence_failure_rolls_back_role_and_grants(
    runtime_engine, integration_database, role_community, role_state, stage
):
    c = role_community
    before = await role_state(c.server_id)

    class FailingSession(AsyncSession):
        async def flush(self, objects=None):
            has_grants = any(isinstance(row, RolePermission) for row in self.new)
            await super().flush(objects)
            if stage == "flush" and has_grants:
                raise RuntimeError("test-only failure after permission insertion")

        async def commit(self):
            await self.flush()
            if stage == "commit":
                raise RuntimeError("test-only failure before commit")
            await super().commit()

    settings = integration_database.runtime.model_copy(
        update={"gateway": GatewayIngressSettings(service_credential="rollback-test-only")}
    )
    app = create_app(settings=settings)
    app.state.session_factory = async_sessionmaker(
        runtime_engine, class_=FailingSession, expire_on_commit=False
    )
    async with AsyncClient(
        transport=ASGITransport(app=app, raise_app_exceptions=False), base_url="http://test"
    ) as client:
        result = await client.post(
            f"/api/v1/servers/{c.server_id}/roles",
            json={"name": "Rollback"},
            headers=identity(c.owner) | {"X-Discordia-Gateway-Authorization": "rollback-test-only"},
        )
    assert result.status_code == 500
    assert await role_state(c.server_id) == before
