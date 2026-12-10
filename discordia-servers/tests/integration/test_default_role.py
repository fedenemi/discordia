"""Committed selection, policy, rollback and the deferred default FK (CA1–CA2).

Deletion contenders are fixture SQL only. DIS-190 owns the public deletion
endpoint and its friendly 409; these cases prove the existing database guard.
"""

from datetime import UTC, datetime
from uuid import uuid4

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import delete, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import GatewayIngressSettings
from app.core.factory import create_app
from app.db.session import create_session_factory
from app.modules.community.models import MembershipRole, Role, RolePermission, Server
from app.modules.community.repository import create_server_atomically

pytestmark = pytest.mark.integration
FIELDS = {"id", "server_id", "name", "permissions", "hierarchy_position", "version", "is_default"}


async def choose(client, community, actor, role_id, *, staff=False):
    return await client.put(
        f"/api/v1/servers/{community.server_id}/default-role",
        headers={"X-Discordia-User-Id": str(actor), "X-Discordia-Is-Staff": str(staff).lower()},
        json={"role_id": str(role_id)},
    )


def assert_only_pointer_changed(before, after, target):
    assert after["default_role_id"] == target
    assert {key: value for key, value in after.items() if key != "default_role_id"} == {
        key: value for key, value in before.items() if key != "default_role_id"
    }


async def test_select_and_repeat_preserve_existing_assignments_versions_grants_and_outbox(
    invitation_client, role_community, role_state, default_role_candidate, runtime_engine
):
    c = role_community
    target = await default_role_candidate(c)
    before = await role_state(c.server_id)
    response = await choose(invitation_client, c, c.owner, target)
    assert response.status_code == 200 and response.headers["Cache-Control"] == "no-store"
    assert set(response.json()) == FIELDS
    assert response.json() == {
        "id": str(target),
        "server_id": str(c.server_id),
        "name": "Selected newcomer",
        "permissions": ["manage_messages", "view_channels"],
        "hierarchy_position": 19,
        "version": 1,
        "is_default": True,
    }
    after = await role_state(c.server_id)
    assert_only_pointer_changed(before, after, target)
    catalog = await invitation_client.get(
        f"/api/v1/servers/{c.server_id}/roles", headers={"X-Discordia-User-Id": str(c.member)}
    )
    assert catalog.status_code == 200
    assert [item["id"] for item in catalog.json()["roles"] if item["is_default"]] == [str(target)]
    async with create_session_factory(runtime_engine)() as session:
        updated_at = (await session.get(Server, c.server_id)).updated_at
    for _ in range(2):
        repeated = await choose(invitation_client, c, c.owner, target)
        assert repeated.status_code == 200 and repeated.json() == response.json()
        assert repeated.headers["Cache-Control"] == "no-store"
        assert await role_state(c.server_id) == after
    async with create_session_factory(runtime_engine)() as session:
        assert (await session.get(Server, c.server_id)).updated_at == updated_at


@pytest.mark.parametrize(
    ("actor_name", "target_name"),
    [
        ("owner", "Operations"),
        ("administrator", "Operations"),
        ("manager", "Voice"),
        ("manager", "Text"),
        ("manager", "Admin"),
    ],
)
async def test_owner_admin_and_manager_apply_the_targets_actual_grant_ceiling(
    invitation_client, role_community, role_state, actor_name, target_name
):
    c = role_community
    before = await role_state(c.server_id)
    target = c.roles[target_name]
    response = await choose(invitation_client, c, getattr(c, actor_name), target)
    assert response.status_code == 200 and response.json()["is_default"] is True
    expected = sorted(row.permission for row in before["permissions"] if row.role_id == target)
    assert response.json()["permissions"] == expected
    assert_only_pointer_changed(before, await role_state(c.server_id), target)


async def test_owner_without_any_assigned_grants_can_select_empty_target(
    invitation_client, role_community, role_state, runtime_engine
):
    c = role_community
    async with create_session_factory(runtime_engine).begin() as session:
        await session.execute(
            delete(MembershipRole).where(MembershipRole.membership_id == c.memberships[c.owner])
        )
    before = await role_state(c.server_id)
    response = await choose(invitation_client, c, c.owner, c.roles["Admin"])
    assert response.status_code == 200 and response.json()["permissions"] == []
    assert_only_pointer_changed(before, await role_state(c.server_id), c.roles["Admin"])


async def test_limited_manager_uses_union_split_over_assigned_roles(
    invitation_client, role_community, role_state, default_role_candidate
):
    c = role_community
    target = await default_role_candidate(c, ["speak", "send_messages", "view_channels"])
    before = await role_state(c.server_id)
    response = await choose(invitation_client, c, c.manager, target)
    assert response.status_code == 200
    assert response.json()["permissions"] == ["send_messages", "speak", "view_channels"]
    assert_only_pointer_changed(before, await role_state(c.server_id), target)


@pytest.mark.parametrize("target_grants", [[], ["view_channels"]])
async def test_limited_manager_does_not_need_unrelated_creation_baseline_grants(
    invitation_client,
    role_community,
    role_state,
    default_role_candidate,
    runtime_engine,
    target_grants,
):
    c = role_community
    target = await default_role_candidate(c, target_grants)
    async with create_session_factory(runtime_engine).begin() as session:
        await session.execute(
            delete(RolePermission).where(
                RolePermission.role_id.in_([c.roles["Voice"], c.roles["Text"]]),
                RolePermission.permission.not_in(target_grants),
            )
        )
    before = await role_state(c.server_id)
    response = await choose(invitation_client, c, c.manager, target)
    assert response.status_code == 200
    assert response.json()["permissions"] == target_grants
    assert_only_pointer_changed(before, await role_state(c.server_id), target)


@pytest.mark.parametrize("actor_name", ["member", "named_admin", "channel_manager", "manager"])
@pytest.mark.parametrize("staff", [False, True])
async def test_no_authority_or_missing_target_grant_denies_without_mutation(
    invitation_client, role_community, role_state, actor_name, staff
):
    c = role_community
    before = await role_state(c.server_id)
    response = await choose(
        invitation_client, c, getattr(c, actor_name), c.roles["Operations"], staff=staff
    )
    assert response.status_code == 403
    assert response.json() == {"detail": "Missing required permission"}
    assert response.headers["Cache-Control"] == "no-store"
    assert await role_state(c.server_id) == before


async def test_creator_high_position_and_role_named_admin_do_not_replace_current_ownership(
    invitation_client, role_community, role_state, runtime_engine
):
    c = role_community
    async with create_session_factory(runtime_engine).begin() as session:
        await session.execute(
            update(Server)
            .where(Server.id == c.server_id)
            .values(owner_membership_id=c.memberships[c.member], created_by_user_id=c.named_admin)
        )
        await session.execute(
            delete(MembershipRole).where(MembershipRole.membership_id == c.memberships[c.owner])
        )
    before = await role_state(c.server_id)
    for actor in (c.owner, c.named_admin):
        response = await choose(invitation_client, c, actor, c.roles["Admin"], staff=True)
        assert response.status_code == 403
        assert response.json() == {"detail": "Missing required permission"}
    assert await role_state(c.server_id) == before


@pytest.mark.parametrize("actor_name", ["member", "outsider"])
async def test_membership_and_authority_denial_precede_unknown_target(
    invitation_client, role_community, role_state, actor_name
):
    c = role_community
    before = await role_state(c.server_id)
    response = await choose(invitation_client, c, getattr(c, actor_name), uuid4())
    status, detail = (
        (404, "Server not found")
        if actor_name == "outsider"
        else (403, "Missing required permission")
    )
    assert response.status_code == status and response.json() == {"detail": detail}
    assert response.headers["Cache-Control"] == "no-store"
    assert await role_state(c.server_id) == before


@pytest.mark.parametrize("state", ["missing", "suspended"])
async def test_missing_or_suspended_server_hides_target_without_mutation(
    invitation_client, role_community, role_state, runtime_engine, state
):
    c = role_community
    if state == "suspended":
        async with create_session_factory(runtime_engine).begin() as session:
            await session.execute(
                update(Server)
                .where(Server.id == c.server_id)
                .values(suspended_at=datetime.now(UTC), suspended_by_user_id=c.owner)
            )
    before = await role_state(c.server_id)
    server_id = uuid4() if state == "missing" else c.server_id
    response = await invitation_client.put(
        f"/api/v1/servers/{server_id}/default-role",
        json={"role_id": str(uuid4())},
        headers={"X-Discordia-User-Id": str(c.owner)},
    )
    assert response.status_code == 404 and response.json() == {"detail": "Server not found"}
    assert response.headers["Cache-Control"] == "no-store"
    assert await role_state(c.server_id) == before


async def test_missing_and_foreign_roles_use_identical_safe_denial(
    invitation_client, role_community, role_state, runtime_engine, fixture_community_cleanup
):
    c = role_community
    async with create_session_factory(runtime_engine).begin() as session:
        foreign = await create_server_atomically(
            session, name="Foreign target", icon_url=None, user_id=c.owner, request_id=uuid4()
        )
        fixture_community_cleanup.add(foreign.server.id)
    before = await role_state(c.server_id)
    for target in (uuid4(), foreign.role.id):
        response = await choose(invitation_client, c, c.owner, target)
        assert response.status_code == 404 and response.json() == {"detail": "Role not found"}
        assert response.headers["Cache-Control"] == "no-store"
        assert await role_state(c.server_id) == before


async def test_replay_rechecks_lost_authority(
    invitation_client, role_community, role_state, runtime_engine
):
    c = role_community
    target = c.roles["Text"]
    assert (await choose(invitation_client, c, c.manager, target)).status_code == 200
    async with create_session_factory(runtime_engine).begin() as session:
        await session.execute(
            delete(RolePermission).where(
                RolePermission.role_id == c.roles["Manager"],
                RolePermission.permission == "manage_roles",
            )
        )
    before = await role_state(c.server_id)
    response = await choose(invitation_client, c, c.manager, target)
    assert response.status_code == 403
    assert response.json() == {"detail": "Missing required permission"}
    assert await role_state(c.server_id) == before


@pytest.mark.parametrize("stage", ["flush", "commit"])
async def test_persistence_failure_propagates_and_rolls_back_the_pointer(
    runtime_engine, integration_database, role_community, role_state, stage
):
    c = role_community
    before = await role_state(c.server_id)
    failure = RuntimeError("fixture selection transaction failure")
    target = c.roles["Admin"]

    class FailingSession(AsyncSession):
        async def flush(self, objects=None):
            await super().flush(objects)
            with self.no_autoflush:
                pointer = await self.scalar(
                    select(Server.default_role_id).where(Server.id == c.server_id)
                )
            if stage == "flush" and pointer == target:
                raise failure

        async def commit(self):
            await self.flush()
            with self.no_autoflush:
                pointer = await self.scalar(
                    select(Server.default_role_id).where(Server.id == c.server_id)
                )
            assert pointer == target
            if stage == "commit":
                raise failure
            await super().commit()

    settings = integration_database.runtime.model_copy(
        update={"gateway": GatewayIngressSettings(service_credential="selection-rollback-only")}
    )
    app = create_app(settings=settings)
    app.state.session_factory = async_sessionmaker(
        runtime_engine, class_=FailingSession, expire_on_commit=False
    )
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
        headers={"X-Discordia-Gateway-Authorization": "selection-rollback-only"},
    ) as client:
        with pytest.raises(RuntimeError) as error:
            await choose(client, c, c.owner, target)
    assert error.value is failure
    assert await role_state(c.server_id) == before


async def assert_default_fk_rejects(factory, role_id):
    async with factory() as session:
        await session.execute(delete(Role).where(Role.id == role_id))
        with pytest.raises(IntegrityError) as error:
            await session.commit()
        assert error.value.orig.sqlstate == "23503"
        assert "fk_servers_default_role" in str(error.value.orig)
        await session.rollback()
    async with factory() as session:
        assert await session.get(Role, role_id) is not None


async def test_selected_default_is_protected_until_another_role_is_selected(
    invitation_client, role_community, role_state, default_role_candidate, runtime_engine
):
    c = role_community
    original = await default_role_candidate(c, [])
    replacement = await default_role_candidate(c, [])
    factory = create_session_factory(runtime_engine)
    assert (await choose(invitation_client, c, c.owner, original)).status_code == 200
    before = await role_state(c.server_id)
    await assert_default_fk_rejects(factory, original)
    assert await role_state(c.server_id) == before
    assert (await choose(invitation_client, c, c.owner, replacement)).status_code == 200
    async with factory.begin() as session:
        await session.execute(delete(Role).where(Role.id == original))
    before = await role_state(c.server_id)
    assert original not in {row.id for row in before["roles"]}
    assert before["default_role_id"] == replacement
    await assert_default_fk_rejects(factory, replacement)
    assert await role_state(c.server_id) == before
