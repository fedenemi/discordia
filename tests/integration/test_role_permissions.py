"""Committed role edits change fresh authority and atomically retain invalidation intent.

Every snapshot uses an independent session. Fixture-only assignments demonstrate
the two-assignee contract without implementing DIS-182 or a downstream consumer.
"""

from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import GatewayIngressSettings, InternalServiceSettings
from app.core.factory import create_app
from app.db.session import create_session_factory
from app.modules.community.models import (
    CommunityOutbox,
    MemberMute,
    MembershipRole,
    Role,
    RolePermission,
    Server,
)
from app.modules.community.repository import create_server_atomically

pytestmark = pytest.mark.integration
BASELINE = ["connect_voice", "create_invites", "send_messages", "speak", "view_channels"]
FIELDS = {"id", "server_id", "name", "permissions", "hierarchy_position", "version", "is_default"}
ACCESS = "/internal/v1/channel-access-decisions"
AUTH = {"X-Service-Authorization": "role-edit-internal-test-only"}


def identity(actor, staff=False):
    return {"X-Discordia-User-Id": str(actor), "X-Discordia-Is-Staff": str(staff).lower()}


def endpoint(c, role_id=None):
    return f"/api/v1/servers/{c.server_id}/roles/{role_id or c.default_role_id}/permissions"


def result(response, status, detail=None):
    assert response.status_code == status
    assert response.headers["Cache-Control"] == "no-store"
    if detail is not None:
        assert response.json() == {"detail": detail}
    return response.json()


async def edit(client, c, permissions, *, role_id=None, actor=None, version=1, staff=False):
    return await client.put(
        endpoint(c, role_id),
        json={"permissions": permissions, "version": version},
        headers=identity(actor or c.owner, staff),
    )


def assert_real_change(before, after, role_id, desired, actor):
    """Compare every preserved row and both counters, not merely the HTTP object."""
    assert after["access_version"] == before["access_version"] + 1
    for key in ["default_role_id", "assignments", "memberships"]:
        assert after[key] == before[key]
    old_roles = {row.id: row for row in before["roles"]}
    new_roles = {row.id: row for row in after["roles"]}
    assert set(old_roles) == set(new_roles)
    for identifier, row in new_roles.items():
        previous = old_roles[identifier]
        assert row.name == previous.name and row.hierarchy_position == previous.hierarchy_position
        assert row.version == previous.version + (identifier == role_id)
    old_audit = {row.id: row for row in before["role_audit"]}
    for row in after["role_audit"]:
        assert row.created_at == old_audit[row.id].created_at
        if row.id == role_id:
            assert row.updated_at > old_audit[row.id].updated_at
        else:
            assert row == old_audit[row.id]
    assert [r for r in after["permissions"] if r.role_id != role_id] == [
        r for r in before["permissions"] if r.role_id != role_id
    ]
    assert [r.permission for r in after["permissions"] if r.role_id == role_id] == sorted(
        set(desired)
    )
    old_events = {row.id: row for row in before["event_rows"]}
    assert all(row in after["event_rows"] for row in old_events.values())
    added = [row for row in after["event_rows"] if row.id not in old_events]
    assert len(added) == 1
    event = added[0]
    assert event.event_type == "servers.permissions_changed.v1"
    assert event.access_version == after["access_version"]
    assert type(event.payload["access_version"]) is int
    assert set(event.payload) == {"server_id", "access_version", "actor_id", "changed_at"}
    assert event.payload["server_id"] == str(event.server_id)
    assert event.payload["actor_id"] == str(actor)
    assert event.payload["access_version"] == event.access_version
    assert UUID(event.payload["server_id"]) == event.server_id
    assert datetime.fromisoformat(event.payload["changed_at"]).utcoffset() is not None
    assert event.created_at.utcoffset() is not None and event.published_at is None


@pytest_asyncio.fixture
async def access_client(runtime_engine, integration_database):
    settings = integration_database.runtime.model_copy(
        update={
            "internal": InternalServiceSettings(service_credential=AUTH["X-Service-Authorization"])
        }
    )
    app = create_app(settings=settings)
    app.state.settings = settings
    app.state.session_factory = create_session_factory(runtime_engine)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        yield client


async def decision(client, c, actor, permission, *, channel=None, server=None):
    channel = channel or (
        c.voice_channel if permission in {"connect_voice", "speak"} else c.text_channel
    )
    return await client.post(
        ACCESS,
        json={
            "user_id": str(actor),
            "server_id": str(server or c.server_id),
            "channel_id": str(channel),
            "permission": permission,
        },
        headers=AUTH,
    )


@pytest.mark.parametrize("actor", ["owner", "administrator", "manager"])
async def test_owner_admin_and_split_grant_manager_replace(
    invitation_client, role_edit_community, role_edit_state, actor
):
    c = role_edit_community
    before = await role_edit_state(c.server_id)
    desired = ["view_channels"]
    response = result(await edit(invitation_client, c, desired, actor=getattr(c, actor)), 200)
    assert set(response) == FIELDS
    assert response["id"] == str(c.default_role_id) and response["is_default"] is True
    assert response["version"] == 2 and response["permissions"] == desired
    assert_real_change(
        before, await role_edit_state(c.server_id), c.default_role_id, desired, getattr(c, actor)
    )


@pytest.mark.parametrize("actor", ["member", "named_admin", "channel_manager"])
@pytest.mark.parametrize("staff", [False, True])
async def test_names_channel_management_and_global_staff_are_not_role_authority(
    invitation_client, role_edit_community, role_edit_state, actor, staff
):
    c = role_edit_community
    before = await role_edit_state(c.server_id)
    result(
        await edit(invitation_client, c, [], actor=getattr(c, actor), staff=staff),
        403,
        "Missing required permission",
    )
    # Target nondisclosure also applies to an absent UUID for the same actor.
    result(
        await edit(invitation_client, c, [], actor=getattr(c, actor), role_id=uuid4()),
        403,
        "Missing required permission",
    )
    assert await role_edit_state(c.server_id) == before


@pytest.mark.parametrize("ceiling", ["old", "new", "identical"])
async def test_manager_must_hold_both_old_and_desired_grants_even_for_noop(
    invitation_client, role_edit_community, role_edit_state, ceiling
):
    c = role_edit_community
    target = c.roles["Operations"] if ceiling != "new" else c.roles["Text"]
    desired = ["administrator"] if ceiling != "old" else []
    before = await role_edit_state(c.server_id)
    result(
        await edit(invitation_client, c, desired, role_id=target, actor=c.manager),
        403,
        "Missing required permission",
    )
    assert await role_edit_state(c.server_id) == before


@pytest.mark.parametrize("actor", ["owner", "administrator"])
@pytest.mark.parametrize("second_admin", [False, True])
async def test_self_administrator_guard_survives_owner_and_second_admin_authority(
    runtime_engine, invitation_client, role_edit_community, role_edit_state, actor, second_admin
):
    c = role_edit_community
    actor_id = getattr(c, actor)
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        if actor == "owner":
            session.add(
                MembershipRole(
                    server_id=c.server_id,
                    membership_id=c.memberships[actor_id],
                    role_id=c.roles["Operations"],
                )
            )
        if second_admin:
            session.add(RolePermission(role_id=c.roles["Admin"], permission="administrator"))
            session.add(
                MembershipRole(
                    server_id=c.server_id,
                    membership_id=c.memberships[actor_id],
                    role_id=c.roles["Admin"],
                )
            )
    before = await role_edit_state(c.server_id)
    result(
        await edit(invitation_client, c, [], actor=actor_id, role_id=c.roles["Operations"]),
        409,
        "Cannot remove your own administrator permission",
    )
    assert await role_edit_state(c.server_id) == before


async def test_assigned_admin_can_keep_administrator_and_remove_unrelated_grants(
    runtime_engine, invitation_client, role_edit_community, role_edit_state
):
    c = role_edit_community
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        session.add(RolePermission(role_id=c.roles["Operations"], permission="manage_messages"))
    before = await role_edit_state(c.server_id)
    response = result(
        await edit(
            invitation_client,
            c,
            ["administrator"],
            actor=c.administrator,
            role_id=c.roles["Operations"],
        ),
        200,
    )
    assert response["permissions"] == ["administrator"]
    assert_real_change(
        before,
        await role_edit_state(c.server_id),
        c.roles["Operations"],
        ["administrator"],
        c.administrator,
    )
    before = await role_edit_state(c.server_id)
    result(
        await edit(
            invitation_client,
            c,
            ["administrator", "administrator"],
            actor=c.administrator,
            role_id=c.roles["Operations"],
            version=2,
        ),
        200,
    )
    assert await role_edit_state(c.server_id) == before


async def test_owner_can_remove_administrator_from_role_assigned_only_to_others(
    invitation_client, role_edit_community, role_edit_state
):
    c = role_edit_community
    before = await role_edit_state(c.server_id)
    result(await edit(invitation_client, c, [], role_id=c.roles["Operations"]), 200)
    assert_real_change(
        before, await role_edit_state(c.server_id), c.roles["Operations"], [], c.owner
    )


async def test_unassigned_administrator_role_does_not_trigger_self_guard(
    runtime_engine, invitation_client, role_edit_community, role_edit_state
):
    c = role_edit_community
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        session.add(RolePermission(role_id=c.roles["Admin"], permission="administrator"))
    before = await role_edit_state(c.server_id)
    result(await edit(invitation_client, c, [], role_id=c.roles["Admin"]), 200)
    assert_real_change(before, await role_edit_state(c.server_id), c.roles["Admin"], [], c.owner)


@pytest.mark.parametrize("state", ["missing", "nonmember", "suspended"])
async def test_inaccessible_server_is_uniform_and_preserves_state(
    runtime_engine, invitation_client, role_edit_community, role_edit_state, state
):
    c = role_edit_community
    factory = create_session_factory(runtime_engine)
    if state == "suspended":
        async with factory.begin() as session:
            await session.execute(
                update(Server)
                .where(Server.id == c.server_id)
                .values(suspended_at=datetime.now(UTC), suspended_by_user_id=uuid4())
            )
    before = await role_edit_state(c.server_id)
    response = await invitation_client.put(
        (
            f"/api/v1/servers/{uuid4() if state == 'missing' else c.server_id}"
            f"/roles/{uuid4()}/permissions"
        ),
        json={"permissions": [], "version": 1},
        headers=identity(c.outsider if state == "nonmember" else c.owner),
    )
    result(response, 404, "Server not found")
    assert await role_edit_state(c.server_id) == before


async def test_absent_and_foreign_roles_are_indistinguishable(
    fixture_community_cleanup,
    runtime_engine,
    invitation_client,
    role_edit_community,
    role_edit_state,
):
    c = role_edit_community
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        other = await create_server_atomically(
            session, name="Foreign", icon_url=None, user_id=c.owner, request_id=uuid4()
        )
        fixture_community_cleanup.add(other.server.id)
    before = await role_edit_state(c.server_id)
    for target in [uuid4(), other.server.default_role_id]:
        result(await edit(invitation_client, c, [], role_id=target), 404, "Role not found")
    assert await role_edit_state(c.server_id) == before


async def test_current_set_noop_preserves_rows_timestamps_and_stale_still_conflicts(
    invitation_client, role_edit_community, role_edit_state
):
    c = role_edit_community
    before = await role_edit_state(c.server_id)
    response = result(await edit(invitation_client, c, list(reversed(BASELINE)) + BASELINE), 200)
    assert response["permissions"] == BASELINE and response["version"] == 1
    assert await role_edit_state(c.server_id) == before
    result(await edit(invitation_client, c, ["view_channels"]), 200)
    after = await role_edit_state(c.server_id)
    for desired in [["view_channels"], []]:
        result(await edit(invitation_client, c, desired), 409, "Role version conflict")
        assert await role_edit_state(c.server_id) == after


@pytest.mark.parametrize("kind", ["unassigned", "redundant", "empty"])
async def test_every_real_set_edit_advances_once_without_assignee_fanout(
    runtime_engine, invitation_client, role_edit_community, role_edit_state, kind
):
    c = role_edit_community
    factory = create_session_factory(runtime_engine)
    target = c.roles["Admin"] if kind == "unassigned" else c.default_role_id
    desired = ["view_channels"] if kind != "empty" else []
    if kind == "redundant":
        async with factory.begin() as session:
            for actor in [c.member, c.peer]:
                session.add(
                    MembershipRole(
                        server_id=c.server_id,
                        membership_id=c.memberships[actor],
                        role_id=c.roles["Text"],
                    )
                )
    before = await role_edit_state(c.server_id)
    result(await edit(invitation_client, c, desired, role_id=target), 200)
    assert_real_change(before, await role_edit_state(c.server_id), target, desired, c.owner)


async def test_created_role_is_editable_through_same_public_contract(
    invitation_client, role_edit_community, role_edit_state
):
    c = role_edit_community
    created = result(
        await invitation_client.post(
            f"/api/v1/servers/{c.server_id}/roles",
            json={"name": "New role"},
            headers=identity(c.owner),
        ),
        201,
    )
    target = UUID(created["id"])
    before = await role_edit_state(c.server_id)
    response = result(await edit(invitation_client, c, ["manage_messages"], role_id=target), 200)
    assert response == created | {"permissions": ["manage_messages"], "version": 2}
    assert_real_change(
        before, await role_edit_state(c.server_id), target, ["manage_messages"], c.owner
    )


@pytest.mark.parametrize("grant", ["manage_messages", "add_reactions"])
async def test_all_assignees_observe_committed_grants_on_next_internal_decision(
    invitation_client, access_client, role_edit_community, role_edit_state, grant
):
    c = role_edit_community
    actors = [c.member, c.peer]
    for actor in actors:
        for permission in ["view_channels", "send_messages", "connect_voice", "speak"]:
            assert (await decision(access_client, c, actor, permission)).status_code == 200
        assert (await decision(access_client, c, actor, grant)).status_code == 404
    desired = ["view_channels", grant]
    result(await edit(invitation_client, c, desired), 200)
    version = (await role_edit_state(c.server_id))["access_version"]
    for actor in actors:
        for permission in ["view_channels", grant]:
            response = result(await decision(access_client, c, actor, permission), 200)
            assert response["access_version"] == version
            assert response["membership_id"] == str(c.memberships[actor])
        for permission in ["send_messages", "connect_voice", "speak"]:
            denied = await decision(access_client, c, actor, permission)
            assert denied.status_code == 404 and denied.json() == {"allowed": False}
        page = await access_client.post(
            ACCESS,
            json={"user_id": str(actor), "server_id": str(c.server_id), "limit": 100},
            headers=AUTH,
        )
        assert page.status_code == 200 and str(c.text_channel) in page.json()["text_channel_ids"]
        assert page.json()["access_version"] == version
    result(await edit(invitation_client, c, [grant], version=2), 200)
    for actor in actors:
        denied = await decision(access_client, c, actor, grant)
        assert denied.status_code == 404 and denied.json() == {"allowed": False}
        page = await access_client.post(
            ACCESS,
            json={"user_id": str(actor), "server_id": str(c.server_id), "limit": 100},
            headers=AUTH,
        )
        assert page.status_code == 404
        assert page.json() == {"allowed": False}
        assert page.headers["Cache-Control"] == "no-store"


async def test_overlap_retains_access_and_admin_bypass_preserves_scope_kind_mutes(
    runtime_engine, invitation_client, access_client, role_edit_community
):
    c = role_edit_community
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        session.add(
            MembershipRole(
                server_id=c.server_id,
                membership_id=c.memberships[c.member],
                role_id=c.roles["Text"],
            )
        )
    result(await edit(invitation_client, c, []), 200)
    assert (await decision(access_client, c, c.member, "send_messages")).status_code == 200
    assert (await decision(access_client, c, c.peer, "view_channels")).status_code == 404
    result(await edit(invitation_client, c, ["administrator"], version=2), 200)
    for actor in [c.owner, c.member, c.peer]:
        for permission in [
            "view_channels",
            "send_messages",
            "connect_voice",
            "speak",
            "manage_messages",
        ]:
            assert (await decision(access_client, c, actor, permission)).status_code == 200
        for permission, channel in [("speak", c.text_channel), ("send_messages", c.voice_channel)]:
            denied = await decision(access_client, c, actor, permission, channel=channel)
            assert denied.status_code == 404 and denied.json() == {"allowed": False}
        denied = await decision(access_client, c, actor, "view_channels", server=uuid4())
        assert denied.status_code == 404 and denied.json() == {"allowed": False}
        assert (
            await decision(access_client, c, actor, "view_channels", channel=uuid4())
        ).status_code == 404
    async with factory.begin() as session:
        for actor in [c.owner, c.peer]:
            session.add(
                MemberMute(
                    server_id=c.server_id,
                    membership_id=c.memberships[actor],
                    created_by_user_id=c.owner,
                    request_id=uuid4(),
                    expires_at=datetime.now(UTC) + timedelta(hours=1),
                )
            )
    for actor in [c.owner, c.peer]:
        for permission in ["send_messages", "speak"]:
            assert (await decision(access_client, c, actor, permission)).status_code == 404
        for permission in ["view_channels", "connect_voice"]:
            assert (await decision(access_client, c, actor, permission)).status_code == 200
    assert (await decision(access_client, c, c.outsider, "view_channels")).status_code == 404
    async with factory.begin() as session:
        await session.execute(
            update(Server)
            .where(Server.id == c.server_id)
            .values(suspended_at=datetime.now(UTC), suspended_by_user_id=uuid4())
        )
    assert (await decision(access_client, c, c.owner, "view_channels")).status_code == 404


@pytest.mark.parametrize(
    "body",
    [
        {"permissions": ["root"], "version": 1},
        {"permissions": [], "version": True},
        {"permissions": [], "version": 1, "actor_id": "forged"},
    ],
)
async def test_validation_failure_cannot_mutate_committed_state(
    invitation_client, role_edit_community, role_edit_state, body
):
    c = role_edit_community
    before = await role_edit_state(c.server_id)
    result(await invitation_client.put(endpoint(c), json=body, headers=identity(c.owner)), 422)
    assert await role_edit_state(c.server_id) == before


@pytest.mark.parametrize("stage", ["flush", "commit"])
async def test_adapter_failure_rolls_back_grants_versions_and_outbox(
    runtime_engine, integration_database, role_edit_community, role_edit_state, stage
):
    c = role_edit_community
    before = await role_edit_state(c.server_id)
    injected_failures = []

    class FailingSession(AsyncSession):
        async def flush(self, objects=None):
            has_edit = any(isinstance(row, (RolePermission, CommunityOutbox)) for row in self.new)
            has_edit = has_edit or any(isinstance(row, Role) for row in self.dirty)
            await super().flush(objects)
            if stage == "flush" and has_edit:
                injected_failures.append("flush")
                raise RuntimeError("test-only failure after flush")

        async def commit(self):
            await self.flush()
            if stage == "commit":
                injected_failures.append("commit")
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
        response = await client.put(
            endpoint(c),
            json={"permissions": [], "version": 1},
            headers=identity(c.owner) | {"X-Discordia-Gateway-Authorization": "rollback-test-only"},
        )
    assert response.status_code == 500
    assert injected_failures == [stage]
    assert await role_edit_state(c.server_id) == before


async def test_manager_cannot_delegate_reactions_without_holding_the_grant(
    invitation_client,
    role_edit_community,
    role_edit_state,
):
    c = role_edit_community
    before = await role_edit_state(c.server_id)
    result(
        await edit(
            invitation_client,
            c,
            ["add_reactions", "view_channels"],
            role_id=c.roles["Text"],
            actor=c.manager,
        ),
        403,
        "Missing required permission",
    )
    assert await role_edit_state(c.server_id) == before
