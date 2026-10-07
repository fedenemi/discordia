"""Committed role deletion removes grants atomically and preserves independent access.

Every observation uses a separate session. Rejected commands compare complete
owned fixture state; failures after cleanup must roll the whole transaction back.
"""

from datetime import UTC, datetime
from uuid import UUID, uuid4

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import GatewayIngressSettings
from app.core.factory import create_app
from app.db.session import create_session_factory
from app.modules.community.models import (
    Channel,
    CommunityOutbox,
    Membership,
    MembershipRole,
    Role,
    RolePermission,
    Server,
)
from app.modules.community.repository import create_server_atomically

pytestmark = pytest.mark.integration


async def remove(client, c, actor, target, version=1, *, staff=False):
    return await client.request(
        "DELETE",
        f"/api/v1/servers/{c.server_id}/roles/{target}",
        headers={"X-Discordia-User-Id": str(actor), "X-Discordia-Is-Staff": str(staff).lower()},
        json={"version": version},
    )


def assert_deleted(before, after, target, actor):
    assert after["roles"] == [row for row in before["roles"] if row.id != target]
    assert after["permissions"] == [row for row in before["permissions"] if row.role_id != target]
    assert after["assignments"] == [row for row in before["assignments"] if row.role_id != target]
    for key in (
        "server_id",
        "owner_membership_id",
        "suspended_at",
        "default_role_id",
        "memberships",
        "channels",
        "invitations",
    ):
        assert after[key] == before[key]
    assert after["access_version"] == before["access_version"] + 1
    prior = {row.id: row for row in before["outbox"]}
    assert {row.id: row for row in after["outbox"] if row.id in prior} == prior
    added = [row for row in after["outbox"] if row.id not in prior]
    assert len(added) == 1
    event = added[0]
    assert event.event_type == "servers.permissions_changed.v1"
    assert event.server_id == after["server_id"]
    assert event.access_version == after["access_version"]
    assert type(event.payload["access_version"]) is int and 0 < event.access_version < 2**63
    assert event.payload.keys() == {"server_id", "access_version", "actor_id", "changed_at"}
    assert event.payload["server_id"] == str(event.server_id)
    assert str(UUID(event.payload["server_id"])) == event.payload["server_id"]
    assert event.payload["actor_id"] == str(actor)
    assert event.payload["access_version"] == event.access_version
    assert event.payload["changed_at"].endswith("Z")
    changed_at = datetime.fromisoformat(event.payload["changed_at"])
    assert changed_at.utcoffset().total_seconds() == 0
    assert event.created_at.utcoffset().total_seconds() == 0
    assert event.published_at is None and event.failed_at is None
    return event


async def test_many_assignments_delete_once_and_leave_survivors_positions_and_memberships(
    invitation_client, role_community, role_state, runtime_engine, default_role_candidate
):
    c = role_community
    target = await default_role_candidate(c, ["view_channels", "manage_messages", "speak"])
    async with create_session_factory(runtime_engine).begin() as session:
        server = await session.get(Server, c.server_id, with_for_update=True)
        assert server is not None
        memberships = [Membership(server_id=c.server_id, user_id=uuid4()) for _ in range(128)]
        session.add_all(memberships)
        await session.flush()
        session.add_all(
            MembershipRole(
                server_id=c.server_id,
                membership_id=member.id,
                role_id=target,
                assigned_by_user_id=c.owner,
            )
            for member in memberships
        )
        session.add_all(
            MembershipRole(server_id=c.server_id, membership_id=member.id, role_id=c.roles["Text"])
            for member in memberships
        )
    invitation = await invitation_client.post(
        f"/api/v1/servers/{c.server_id}/invitations",
        json={},
        headers={"X-Discordia-User-Id": str(c.owner)},
    )
    assert invitation.status_code == 201
    before = await role_state(c.server_id)
    assert len([row for row in before["assignments"] if row.role_id == target]) == 128
    response = await remove(invitation_client, c, c.owner, target)
    assert response.status_code == 204 and response.content == b""
    assert response.headers["Cache-Control"] == "no-store"
    assert_deleted(before, await role_state(c.server_id), target, c.owner)


@pytest.mark.parametrize(
    "actor_name,target_name",
    [
        ("owner", "Operations"),
        ("administrator", "Channels"),
        ("manager", "Voice"),
        ("manager", "Text"),
        ("manager", "Admin"),
        ("administrator", "Operations"),
        ("manager", "Manager"),
    ],
)
async def test_policy_allows_bypass_split_union_empty_and_self_held_role_deletion(
    invitation_client, role_community, role_state, actor_name, target_name
):
    c = role_community
    before = await role_state(c.server_id)
    actor, target = getattr(c, actor_name), c.roles[target_name]
    response = await remove(invitation_client, c, actor, target)
    assert response.status_code == 204 and response.headers["Cache-Control"] == "no-store"
    assert_deleted(before, await role_state(c.server_id), target, actor)


async def test_owner_without_assigned_grants_can_delete_unassigned_empty_role(
    invitation_client, role_community, role_state, runtime_engine, default_role_candidate
):
    c = role_community
    target = await default_role_candidate(c, [])
    async with create_session_factory(runtime_engine).begin() as session:
        await session.execute(
            delete(MembershipRole).where(MembershipRole.membership_id == c.memberships[c.owner])
        )
    before = await role_state(c.server_id)
    assert not any(row.role_id == target for row in before["assignments"])
    assert (await remove(invitation_client, c, c.owner, target)).status_code == 204
    assert_deleted(before, await role_state(c.server_id), target, c.owner)


async def test_limited_manager_deletes_target_using_union_of_several_assigned_roles(
    invitation_client, role_community, role_state, default_role_candidate
):
    c = role_community
    target = await default_role_candidate(c, ["speak", "send_messages", "view_channels"])
    before = await role_state(c.server_id)
    assert (await remove(invitation_client, c, c.manager, target)).status_code == 204
    assert_deleted(before, await role_state(c.server_id), target, c.manager)


@pytest.mark.parametrize("actor_name", ["member", "named_admin", "channel_manager", "manager"])
@pytest.mark.parametrize("staff", [False, True])
async def test_no_authority_or_failed_ceiling_is_403_even_with_names_positions_and_staff(
    invitation_client, role_community, role_state, actor_name, staff
):
    c = role_community
    before = await role_state(c.server_id)
    response = await remove(
        invitation_client, c, getattr(c, actor_name), c.roles["Operations"], staff=staff
    )
    assert response.status_code == 403 and response.json() == {
        "detail": "Missing required permission",
    }
    assert response.headers["Cache-Control"] == "no-store"
    assert await role_state(c.server_id) == before


@pytest.mark.parametrize("condition", ["outsider", "departure", "suspension", "missing_server"])
async def test_inaccessible_server_is_hidden_before_target_and_never_mutated(
    invitation_client, role_community, role_state, runtime_engine, condition
):
    c = role_community
    actor = c.outsider if condition == "outsider" else c.manager
    async with create_session_factory(runtime_engine).begin() as session:
        if condition == "departure":
            await session.execute(delete(Membership).where(Membership.id == c.memberships[actor]))
        if condition == "suspension":
            await session.execute(
                update(Server)
                .where(Server.id == c.server_id)
                .values(suspended_at=datetime.now(UTC), suspended_by_user_id=c.owner)
            )
    before = await role_state(c.server_id)
    server_id = c.server_id
    if condition == "missing_server":
        c.server_id = uuid4()
    try:
        response = await remove(invitation_client, c, actor, c.roles["Admin"])
    finally:
        c.server_id = server_id
    assert response.status_code == 404 and response.json() == {"detail": "Server not found"}
    assert response.headers["Cache-Control"] == "no-store"
    assert await role_state(c.server_id) == before


async def test_foreign_absent_and_repeated_targets_have_same_404_and_no_extra_intent(
    invitation_client, role_community, role_state, runtime_engine, fixture_community_cleanup
):
    c = role_community
    async with create_session_factory(runtime_engine).begin() as session:
        foreign = await create_server_atomically(
            session,
            name="Foreign delete fixture",
            icon_url=None,
            user_id=c.owner,
            request_id=uuid4(),
        )
        fixture_community_cleanup.add(foreign.server.id)
    foreign_before = await role_state(foreign.server.id)
    target = c.roles["Admin"]
    assert (await remove(invitation_client, c, c.owner, target)).status_code == 204
    before = await role_state(c.server_id)
    for role_id in (foreign.server.default_role_id, uuid4(), target):
        response = await remove(invitation_client, c, c.owner, role_id)
        assert response.status_code == 404 and response.json() == {"detail": "Role not found"}
        assert response.headers["Cache-Control"] == "no-store"
        assert await role_state(c.server_id) == before
        assert await role_state(foreign.server.id) == foreign_before
    response = await remove(invitation_client, c, c.member, target)
    assert response.status_code == 403 and response.json() == {
        "detail": "Missing required permission",
    }
    assert await role_state(c.server_id) == before


@pytest.mark.parametrize("actor_name", ["owner", "administrator", "manager"])
@pytest.mark.parametrize("version", [1, 2])
async def test_default_guard_precedes_revision_conflict_for_all_authorities(
    invitation_client, role_community, role_state, actor_name, version
):
    c = role_community
    before = await role_state(c.server_id)
    response = await remove(
        invitation_client,
        c,
        getattr(c, actor_name),
        c.default_role_id,
        version,
    )
    assert response.status_code == 409
    assert response.json() == {"detail": "Default role cannot be deleted"}
    assert response.headers["Cache-Control"] == "no-store"
    assert await role_state(c.server_id) == before


async def test_stale_version_rejects_without_any_state_change(
    invitation_client, role_community, role_state
):
    c = role_community
    before = await role_state(c.server_id)
    response = await remove(invitation_client, c, c.owner, c.roles["Admin"], 2)
    assert response.status_code == 409 and response.json() == {"detail": "Role version conflict"}
    assert response.headers["Cache-Control"] == "no-store"
    assert await role_state(c.server_id) == before


async def test_original_bootstrap_role_can_be_deleted_after_replacement_selection(
    invitation_client, role_community, role_state
):
    c = role_community
    selected = await invitation_client.put(
        f"/api/v1/servers/{c.server_id}/default-role",
        json={"role_id": str(c.roles["Text"])},
        headers={"X-Discordia-User-Id": str(c.owner)},
    )
    assert selected.status_code == 200
    before = await role_state(c.server_id)
    assert (await remove(invitation_client, c, c.owner, c.default_role_id)).status_code == 204
    assert_deleted(before, await role_state(c.server_id), c.default_role_id, c.owner)


@pytest.mark.parametrize("overlap", [False, True])
async def test_fresh_single_and_page_decisions_drop_unique_grants_and_preserve_overlap_and_bypass(
    invitation_client, role_community, role_state, runtime_engine, default_role_candidate, overlap
):
    c = role_community
    target = await default_role_candidate(c, ["view_channels", "manage_messages"])
    async with create_session_factory(runtime_engine).begin() as session:
        if not overlap:
            await session.execute(
                delete(MembershipRole).where(
                    MembershipRole.membership_id == c.memberships[c.member]
                )
            )
        session.add(
            MembershipRole(
                server_id=c.server_id, membership_id=c.memberships[c.member], role_id=target
            )
        )
        channel = await session.scalar(
            select(Channel.id).where(Channel.server_id == c.server_id, Channel.kind == "text")
        )

    async def access(actor, permission=None):
        body = {"user_id": str(actor), "channel_id": str(channel), "server_id": str(c.server_id)}
        if permission:
            body["permission"] = permission
        return await invitation_client.post(
            "/internal/v1/channel-access-decisions",
            json=body,
            headers={"X-Test-Selection-Service": "selection-access-test-only"},
        )

    assert (await access(c.member, "manage_messages")).status_code == 200
    before = await role_state(c.server_id)
    assert (await remove(invitation_client, c, c.owner, target)).status_code == 204
    assert_deleted(before, await role_state(c.server_id), target, c.owner)
    denied = await access(c.member, "manage_messages")
    assert denied.status_code == 404 and denied.json() == {"allowed": False}
    view = await access(c.member, "view_channels")
    assert view.status_code == (200 if overlap else 404)
    if overlap:
        assert view.json()["access_version"] == before["access_version"] + 1
        assert view.json()["membership_id"] == str(c.memberships[c.member])
    for actor in (c.owner, c.administrator):
        bypass = await access(actor, "manage_messages")
        assert bypass.status_code == 200
        assert bypass.json()["access_version"] == before["access_version"] + 1
    page = await invitation_client.post(
        "/internal/v1/channel-access-decisions",
        json={"user_id": str(c.member), "server_id": str(c.server_id), "limit": 100},
        headers={"X-Test-Selection-Service": "selection-access-test-only"},
    )
    assert page.status_code == (200 if overlap else 404)
    if overlap:
        assert str(channel) in page.json()["text_channel_ids"]
        assert page.json()["access_version"] == before["access_version"] + 1
    else:
        assert page.json() == {"allowed": False}


@pytest.mark.parametrize("stage", ["flush", "commit"])
async def test_failure_after_children_and_version_restores_all_state(
    runtime_engine, integration_database, role_community, role_state, stage
):
    c = role_community
    target = c.roles["Text"]
    before = await role_state(c.server_id)
    failure = RuntimeError("fixture deletion transaction failure")
    injected = []

    class FailingSession(AsyncSession):
        async def inspect_cleanup(self):
            with self.no_autoflush:
                role = await self.get(Role, target, populate_existing=True)
                version = await self.scalar(
                    select(Server.access_version).where(Server.id == c.server_id)
                )
                if role is None and version == before["access_version"] + 1:
                    assignments = await self.scalar(
                        select(func.count())
                        .select_from(MembershipRole)
                        .where(MembershipRole.role_id == target)
                    )
                    permissions = await self.scalar(
                        select(func.count())
                        .select_from(RolePermission)
                        .where(RolePermission.role_id == target)
                    )
                    assert assignments == permissions == 0
                    events = await self.scalar(
                        select(func.count())
                        .select_from(CommunityOutbox)
                        .where(
                            CommunityOutbox.server_id == c.server_id,
                            CommunityOutbox.event_type == "servers.permissions_changed.v1",
                        )
                    )
                    return events == 1
                return False

        async def flush(self, objects=None):
            await super().flush(objects)
            if stage == "flush" and await self.inspect_cleanup():
                injected.append(stage)
                raise failure

        async def commit(self):
            await self.flush()
            assert await self.inspect_cleanup()
            if stage == "commit":
                injected.append(stage)
                raise failure
            await super().commit()

    settings = integration_database.runtime.model_copy(
        update={"gateway": GatewayIngressSettings(service_credential="deletion-rollback-only")}
    )
    app = create_app(settings=settings)
    app.state.session_factory = async_sessionmaker(
        runtime_engine, class_=FailingSession, expire_on_commit=False
    )
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
        headers={"X-Discordia-Gateway-Authorization": "deletion-rollback-only"},
    ) as client:
        with pytest.raises(RuntimeError) as error:
            await remove(client, c, c.owner, target)
    assert error.value is failure and injected == [stage]
    assert await role_state(c.server_id) == before
