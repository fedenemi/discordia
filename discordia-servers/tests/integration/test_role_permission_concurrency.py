"""Real PostgreSQL lock waits prove fresh authorization and serialized edit versions.

pg_blocking_pids provides overlap evidence. Bounded polling only yields to the
database, and every cancelled contender is drained before fixture resources close.
"""

import asyncio
from datetime import UTC, datetime
from uuid import uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.db.session import create_session_factory
from app.modules.community.models import Membership, MembershipRole, Role, RolePermission, Server
from app.modules.community.repository import create_server_atomically
from app.modules.community.roles import replace_role_permissions
from app.modules.community.schemas import ReplaceRolePermissionsRequest
from tests.integration.test_role_concurrency import cancel_pending, wait_until_blocked

pytestmark = pytest.mark.integration


async def replace(factory, c, role_id, permissions, pid, actor=None, version=1):
    async with factory() as session:
        pid.set_result(await session.scalar(select(func.pg_backend_pid())))
        return await replace_role_permissions(
            session,
            actor or c.owner,
            c.server_id,
            role_id,
            ReplaceRolePermissionsRequest(permissions=permissions, version=version),
        )


def permission_events(state):
    return [
        row for row in state["event_rows"] if row.event_type == "servers.permissions_changed.v1"
    ]


@pytest.mark.parametrize("same_role", [False, True])
async def test_contending_replacements_serialize_role_and_server_versions(
    runtime_engine, role_edit_community, role_edit_state, same_role
):
    c = role_edit_community
    factory = create_session_factory(runtime_engine)
    before = await role_edit_state(c.server_id)
    targets = [c.default_role_id, c.default_role_id if same_role else c.roles["Text"]]
    tasks = []
    try:
        async with factory.begin() as holder:
            await holder.scalar(select(Server.id).where(Server.id == c.server_id).with_for_update())
            pids = [asyncio.get_running_loop().create_future() for _ in targets]
            tasks = [
                asyncio.create_task(replace(factory, c, target, [], pid))
                for target, pid in zip(targets, pids, strict=True)
            ]
            await asyncio.gather(*(wait_until_blocked(factory, pid) for pid in pids))
        outcomes = await asyncio.wait_for(
            asyncio.gather(*tasks, return_exceptions=True), timeout=10
        )
    finally:
        await cancel_pending(tasks)
    successes = [item for item in outcomes if not isinstance(item, BaseException)]
    failures = [item for item in outcomes if isinstance(item, BaseException)]
    changes = 1 if same_role else 2
    assert len(successes) == changes and all(item.version == 2 for item in successes)
    if same_role:
        assert len(failures) == 1 and isinstance(failures[0], HTTPException)
        assert failures[0].status_code == 409 and failures[0].detail == "Role version conflict"
    else:
        assert failures == []
    after = await role_edit_state(c.server_id)
    assert after["access_version"] == before["access_version"] + changes
    events = permission_events(after)
    assert len(events) == changes
    assert sorted(row.access_version for row in events) == list(
        range(before["access_version"] + 1, before["access_version"] + changes + 1)
    )
    assert all(row.payload["access_version"] == row.access_version for row in events)
    for row in after["roles"]:
        old = next(old for old in before["roles"] if old.id == row.id)
        assert row.version == old.version + (row.id in targets)
    assert after["assignments"] == before["assignments"]


@pytest.mark.parametrize(
    ("change", "status", "detail"),
    [
        ("authority", 403, "Missing required permission"),
        ("old_ceiling", 403, "Missing required permission"),
        ("desired_ceiling", 403, "Missing required permission"),
        ("departure", 404, "Server not found"),
        ("rejoin", 403, "Missing required permission"),
        ("suspension", 404, "Server not found"),
        ("version", 409, "Role version conflict"),
        ("assignment_added", 409, "Cannot remove your own administrator permission"),
    ],
)
async def test_waiting_edit_rechecks_committed_membership_grants_revision_and_assignment(
    runtime_engine, role_edit_community, role_edit_state, change, status, detail
):
    c = role_edit_community
    factory = create_session_factory(runtime_engine)
    before = await role_edit_state(c.server_id)
    actor = c.owner if change in {"version", "assignment_added"} else c.manager
    target = c.roles["Operations"] if change == "assignment_added" else c.default_role_id
    desired = ["send_messages"] if change == "desired_ceiling" else []
    tasks = []
    try:
        async with factory.begin() as holder:
            await holder.scalar(select(Server.id).where(Server.id == c.server_id).with_for_update())
            pid = asyncio.get_running_loop().create_future()
            contender = asyncio.create_task(replace(factory, c, target, desired, pid, actor))
            tasks.append(contender)
            await wait_until_blocked(factory, pid)
            if change in {"authority", "old_ceiling", "desired_ceiling"}:
                role_id = c.roles["Manager"] if change == "authority" else c.roles["Text"]
                permission = "manage_roles" if change == "authority" else "send_messages"
                await holder.execute(
                    delete(RolePermission).where(
                        RolePermission.role_id == role_id,
                        RolePermission.permission == permission,
                    )
                )
                if change == "desired_ceiling":
                    # Old grants fit the new union; only the desired grant exceeds it.
                    await holder.execute(
                        delete(RolePermission).where(
                            RolePermission.role_id == target,
                            RolePermission.permission == permission,
                        )
                    )
            elif change in {"departure", "rejoin"}:
                await holder.execute(
                    delete(Membership).where(Membership.id == c.memberships[actor])
                )
                if change == "rejoin":
                    holder.add(Membership(server_id=c.server_id, user_id=actor))
            elif change == "suspension":
                await holder.execute(
                    update(Server)
                    .where(Server.id == c.server_id)
                    .values(suspended_at=datetime.now(UTC), suspended_by_user_id=uuid4())
                )
            elif change == "version":
                await holder.execute(update(Role).where(Role.id == target).values(version=2))
            else:
                holder.add(
                    MembershipRole(
                        server_id=c.server_id,
                        membership_id=c.memberships[actor],
                        role_id=target,
                    )
                )
        with pytest.raises(HTTPException) as error:
            await asyncio.wait_for(contender, timeout=10)
        assert error.value.status_code == status and error.value.detail == detail
    finally:
        await cancel_pending(tasks)
    after = await role_edit_state(c.server_id)
    assert after["access_version"] == before["access_version"]
    assert after["event_rows"] == before["event_rows"]
    assert after["default_role_id"] == before["default_role_id"]
    if change != "version":
        assert after["roles"] == before["roles"]
    else:
        assert next(row for row in after["roles"] if row.id == target).version == 2


async def test_assignment_removed_while_waiting_uses_current_membership_identity(
    runtime_engine, role_edit_community, role_edit_state
):
    c = role_edit_community
    factory = create_session_factory(runtime_engine)
    target = c.roles["Operations"]
    async with factory.begin() as session:
        session.add(
            MembershipRole(
                server_id=c.server_id, membership_id=c.memberships[c.owner], role_id=target
            )
        )
    before = await role_edit_state(c.server_id)
    tasks = []
    try:
        async with factory.begin() as holder:
            await holder.scalar(select(Server.id).where(Server.id == c.server_id).with_for_update())
            pid = asyncio.get_running_loop().create_future()
            contender = asyncio.create_task(replace(factory, c, target, [], pid))
            tasks.append(contender)
            await wait_until_blocked(factory, pid)
            await holder.execute(
                delete(MembershipRole).where(
                    MembershipRole.membership_id == c.memberships[c.owner],
                    MembershipRole.role_id == target,
                )
            )
        response = await asyncio.wait_for(contender, timeout=10)
        assert response.permissions == [] and response.version == 2
    finally:
        await cancel_pending(tasks)
    after = await role_edit_state(c.server_id)
    assert after["access_version"] == before["access_version"] + 1
    assert len(permission_events(after)) == 1


async def test_rolled_back_contender_consumes_no_revision_or_event(
    runtime_engine, role_edit_community, role_edit_state
):
    c = role_edit_community
    factory = create_session_factory(runtime_engine)
    before = await role_edit_state(c.server_id)
    commit_entered = asyncio.Event()
    release_failure = asyncio.Event()

    class FailingCommit(AsyncSession):
        async def commit(self):
            await self.flush()
            commit_entered.set()
            await asyncio.wait_for(release_failure.wait(), timeout=10)
            raise RuntimeError("test-only contender commit failure")

    failing = async_sessionmaker(runtime_engine, class_=FailingCommit, expire_on_commit=False)
    tasks = []
    try:
        async with factory.begin() as holder:
            await holder.scalar(select(Server.id).where(Server.id == c.server_id).with_for_update())
            pids = [asyncio.get_running_loop().create_future() for _ in range(2)]
            tasks = [asyncio.create_task(replace(failing, c, c.default_role_id, [], pids[0]))]
            await wait_until_blocked(factory, pids[0])
        await asyncio.wait_for(commit_entered.wait(), timeout=10)
        tasks.append(asyncio.create_task(replace(factory, c, c.default_role_id, [], pids[1])))
        await wait_until_blocked(factory, pids[1])
        release_failure.set()
        outcomes = await asyncio.wait_for(
            asyncio.gather(*tasks, return_exceptions=True), timeout=10
        )
    finally:
        await cancel_pending(tasks)
    assert isinstance(outcomes[0], RuntimeError)
    assert outcomes[1].version == 2 and outcomes[1].permissions == []
    after = await role_edit_state(c.server_id)
    assert after["access_version"] == before["access_version"] + 1
    assert len(permission_events(after)) == 1


async def test_rejoined_administrator_does_not_inherit_old_target_assignment_guard(
    runtime_engine, role_edit_community, role_edit_state
):
    c = role_edit_community
    factory = create_session_factory(runtime_engine)
    before = await role_edit_state(c.server_id)
    tasks = []
    try:
        async with factory.begin() as holder:
            await holder.scalar(select(Server.id).where(Server.id == c.server_id).with_for_update())
            pid = asyncio.get_running_loop().create_future()
            contender = asyncio.create_task(
                replace(factory, c, c.roles["Operations"], [], pid, c.administrator)
            )
            tasks.append(contender)
            await wait_until_blocked(factory, pid)
            await holder.execute(
                delete(Membership).where(Membership.id == c.memberships[c.administrator])
            )
            membership = Membership(server_id=c.server_id, user_id=c.administrator)
            holder.add(membership)
            await holder.flush([membership])
            holder.add(RolePermission(role_id=c.roles["Admin"], permission="administrator"))
            holder.add(
                MembershipRole(
                    server_id=c.server_id, membership_id=membership.id, role_id=c.roles["Admin"]
                )
            )
        response = await asyncio.wait_for(contender, timeout=10)
        assert response.permissions == [] and response.version == 2
    finally:
        await cancel_pending(tasks)
    after = await role_edit_state(c.server_id)
    assert after["access_version"] == before["access_version"] + 1
    assert len(permission_events(after)) == 1
    assert membership.id != c.memberships[c.administrator]
    assert all(row.membership_id != c.memberships[c.administrator] for row in after["assignments"])


async def test_independent_server_edit_progresses_behind_another_server_fence(
    fixture_community_cleanup, runtime_engine, role_edit_community, role_edit_state
):
    c = role_edit_community
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        other = await create_server_atomically(
            session, name="Independent", icon_url=None, user_id=c.owner, request_id=uuid4()
        )
        fixture_community_cleanup.add(other.server.id)
    before = await role_edit_state(other.server.id)
    tasks = []
    try:
        async with factory.begin() as holder:
            await holder.scalar(select(Server.id).where(Server.id == c.server_id).with_for_update())
            pid = asyncio.get_running_loop().create_future()
            contender = asyncio.create_task(replace(factory, c, c.default_role_id, [], pid))
            tasks.append(contender)
            await wait_until_blocked(factory, pid)
            async with factory() as session:
                response = await asyncio.wait_for(
                    replace_role_permissions(
                        session,
                        c.owner,
                        other.server.id,
                        other.server.default_role_id,
                        ReplaceRolePermissionsRequest(permissions=[], version=1),
                    ),
                    timeout=5,
                )
            assert response.version == 2
        await asyncio.wait_for(contender, timeout=10)
    finally:
        await cancel_pending(tasks)
    after = await role_edit_state(other.server.id)
    assert after["access_version"] == before["access_version"] + 1
    assert len(permission_events(after)) == 1
