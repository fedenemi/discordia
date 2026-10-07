"""Real server fences order deletion with writers and refresh state after waits.

Contenders use independent committed sessions. PostgreSQL blocking PIDs provide
the overlap evidence; bounded polling only yields to the database. Fixture writers
stand in for assignment/edit commands that are outside DIS-190's API scope.
"""

import asyncio
from datetime import UTC, datetime
from uuid import UUID

import pytest
from fastapi import HTTPException
from sqlalchemy import delete, func, select, update
from sqlalchemy.exc import IntegrityError
from test_default_role_concurrency import (
    cancel_pending,
    choose,
    invitation,
    join,
    probe_selection_lock,
    wait_until_blocked,
)
from test_role_deletion import assert_deleted, remove

from app.db.session import create_session_factory
from app.modules.community.models import Membership, MembershipRole, Role, RolePermission, Server
from app.modules.community.roles import delete_role
from app.modules.community.schemas import DeleteRoleRequest

pytestmark = pytest.mark.integration


@pytest.mark.parametrize(
    "change,status,detail",
    [
        ("departure", 404, "Server not found"),
        ("suspension", 404, "Server not found"),
        ("management", 403, "Missing required permission"),
        ("actor_grant", 403, "Missing required permission"),
        ("target_ceiling", 403, "Missing required permission"),
        ("version", 409, "Role version conflict"),
        ("default_and_version", 409, "Default role cannot be deleted"),
    ],
)
async def test_waiting_deletion_reads_committed_membership_authority_grants_default_and_version(
    invitation_client,
    role_community,
    role_state,
    default_role_candidate,
    runtime_engine,
    monkeypatch,
    change,
    status,
    detail,
):
    c = role_community
    target = await default_role_candidate(c, ["view_channels"])
    factory = create_session_factory(runtime_engine)
    pid = asyncio.get_running_loop().create_future()
    probe_selection_lock(monkeypatch, [pid])
    tasks = []
    try:
        async with factory.begin() as holder:
            await holder.scalar(select(Server.id).where(Server.id == c.server_id).with_for_update())
            tasks.append(asyncio.create_task(remove(invitation_client, c, c.manager, target)))
            await wait_until_blocked(factory, pid)
            if change == "departure":
                await holder.execute(
                    delete(Membership).where(Membership.id == c.memberships[c.manager])
                )
            elif change == "suspension":
                await holder.execute(
                    update(Server)
                    .where(Server.id == c.server_id)
                    .values(suspended_at=datetime.now(UTC), suspended_by_user_id=c.owner)
                )
            elif change == "target_ceiling":
                holder.add(RolePermission(role_id=target, permission="manage_messages"))
                await holder.execute(update(Role).where(Role.id == target).values(version=2))
            elif change in {"version", "default_and_version"}:
                await holder.execute(update(Role).where(Role.id == target).values(version=2))
                if change == "default_and_version":
                    await holder.execute(
                        update(Server)
                        .where(Server.id == c.server_id)
                        .values(default_role_id=target)
                    )
            else:
                role = c.roles["Manager"] if change == "management" else c.roles["Text"]
                permission = "manage_roles" if change == "management" else "view_channels"
                await holder.execute(
                    delete(RolePermission).where(
                        RolePermission.role_id == role, RolePermission.permission == permission
                    )
                )
        committed = await role_state(c.server_id)
        response = await asyncio.wait_for(tasks[0], timeout=10)
    finally:
        await cancel_pending(tasks)
    assert response.status_code == status and response.json() == {"detail": detail}
    assert response.headers["Cache-Control"] == "no-store"
    assert await role_state(c.server_id) == committed


async def test_assignment_committed_first_is_removed_completely_by_waiting_deletion(
    invitation_client,
    role_community,
    role_state,
    default_role_candidate,
    runtime_engine,
    monkeypatch,
):
    c = role_community
    target = await default_role_candidate(c, ["view_channels"])
    before = await role_state(c.server_id)
    factory = create_session_factory(runtime_engine)
    pid = asyncio.get_running_loop().create_future()
    probe_selection_lock(monkeypatch, [pid])
    tasks = []
    try:
        async with factory.begin() as holder:
            await holder.scalar(select(Server.id).where(Server.id == c.server_id).with_for_update())
            holder.add(
                MembershipRole(
                    server_id=c.server_id, membership_id=c.memberships[c.member], role_id=target
                )
            )
            await holder.flush()
            # Observe the pending writer from its own transaction before deletion can win.
            assigned = await holder.scalar(
                select(MembershipRole.role_id).where(
                    MembershipRole.membership_id == c.memberships[c.member],
                    MembershipRole.role_id == target,
                )
            )
            assert assigned == target
            tasks.append(asyncio.create_task(remove(invitation_client, c, c.owner, target)))
            await wait_until_blocked(factory, pid)
        response = await asyncio.wait_for(tasks[0], timeout=10)
    finally:
        await cancel_pending(tasks)
    assert response.status_code == 204
    after = await role_state(c.server_id)
    assert_deleted(before, after, target, c.owner)
    assert target not in {row.id for row in after["roles"]}
    assert target not in {row.role_id for row in after["assignments"]}
    events = [row for row in after["outbox"] if row.event_type == "servers.permissions_changed.v1"]
    assert len(events) == 1


async def test_deletion_committed_first_prevents_waiting_assignment_without_orphans(
    invitation_client,
    role_community,
    role_state,
    default_role_candidate,
    runtime_engine,
    monkeypatch,
):
    c = role_community
    target = await default_role_candidate(c, [])
    before = await role_state(c.server_id)
    factory = create_session_factory(runtime_engine)
    held, release = asyncio.Event(), asyncio.Event()
    deletion_pid, assignment_pid = [asyncio.get_running_loop().create_future() for _ in range(2)]
    probe_selection_lock(monkeypatch, [deletion_pid], held=held, release=release)

    async def assign():
        async with factory() as session:
            assignment_pid.set_result(await session.scalar(select(func.pg_backend_pid())))
            await session.scalar(
                select(Server.id).where(Server.id == c.server_id).with_for_update()
            )
            role = await session.scalar(
                select(Role.id).where(Role.id == target, Role.server_id == c.server_id)
            )
            assert role is None
            session.add(
                MembershipRole(
                    server_id=c.server_id, membership_id=c.memberships[c.member], role_id=target
                )
            )
            # The retained FK also fences a stale fixture writer that ignores target absence.
            with pytest.raises(IntegrityError) as error:
                await session.commit()
            assert error.value.orig.sqlstate == "23503"
            assert "fk_membership_roles_role" in str(error.value.orig)
            await session.rollback()

    tasks = []
    try:
        tasks.append(asyncio.create_task(remove(invitation_client, c, c.owner, target)))
        await asyncio.wait_for(held.wait(), timeout=5)
        tasks.append(asyncio.create_task(assign()))
        await wait_until_blocked(factory, assignment_pid)
        release.set()
        responses = await asyncio.wait_for(asyncio.gather(*tasks), timeout=10)
    finally:
        release.set()
        await cancel_pending(tasks)
    assert responses[0].status_code == 204
    after = await role_state(c.server_id)
    assert_deleted(before, after, target, c.owner)
    assert target not in {row.id for row in after["roles"]}
    assert target not in {row.role_id for row in after["assignments"]}


@pytest.mark.parametrize("same_role", [False, True])
async def test_two_real_deletes_serialize_into_one_or_two_monotonic_intents(
    invitation_client,
    role_community,
    role_state,
    default_role_candidate,
    runtime_engine,
    monkeypatch,
    same_role,
):
    c = role_community
    first = await default_role_candidate(c, [])
    second = first if same_role else await default_role_candidate(c, ["view_channels"])
    before = await role_state(c.server_id)
    factory = create_session_factory(runtime_engine)
    held, release = asyncio.Event(), asyncio.Event()
    pids = [asyncio.get_running_loop().create_future() for _ in range(2)]
    probe_selection_lock(monkeypatch, pids, held=held, release=release)
    tasks = []
    try:
        tasks.append(asyncio.create_task(remove(invitation_client, c, c.owner, first)))
        await asyncio.wait_for(held.wait(), timeout=5)
        tasks.append(asyncio.create_task(remove(invitation_client, c, c.owner, second)))
        await wait_until_blocked(factory, pids[1])
        release.set()
        responses = await asyncio.wait_for(asyncio.gather(*tasks), timeout=10)
    finally:
        release.set()
        await cancel_pending(tasks)
    assert [response.status_code for response in responses] == [204, 404 if same_role else 204]
    assert all(response.headers["Cache-Control"] == "no-store" for response in responses)
    if same_role:
        assert responses[1].json() == {"detail": "Role not found"}
    after = await role_state(c.server_id)
    delta = 1 if same_role else 2
    assert after["access_version"] == before["access_version"] + delta
    events = [row for row in after["outbox"] if row.id not in {old.id for old in before["outbox"]}]
    assert len(events) == delta
    assert sorted(row.access_version for row in events) == list(
        range(before["access_version"] + 1, before["access_version"] + delta + 1)
    )
    assert all(row.event_type == "servers.permissions_changed.v1" for row in events)
    assert {first, second}.isdisjoint(row.id for row in after["roles"])


async def test_replacement_selected_first_allows_waiting_old_default_delete_and_later_real_join(
    invitation_client,
    role_community,
    role_state,
    default_role_candidate,
    runtime_engine,
    monkeypatch,
):
    c = role_community
    replacement = await default_role_candidate(c, ["view_channels"])
    _, token = await invitation(invitation_client, c)
    before = await role_state(c.server_id)
    factory = create_session_factory(runtime_engine)
    held, release = asyncio.Event(), asyncio.Event()
    pids = [asyncio.get_running_loop().create_future() for _ in range(2)]
    probe_selection_lock(monkeypatch, pids, held=held, release=release)
    tasks = []
    try:
        tasks.append(asyncio.create_task(choose(invitation_client, c, c.owner, replacement)))
        await asyncio.wait_for(held.wait(), timeout=5)
        tasks.append(asyncio.create_task(remove(invitation_client, c, c.owner, c.default_role_id)))
        await wait_until_blocked(factory, pids[1])
        release.set()
        results = await asyncio.wait_for(asyncio.gather(*tasks), timeout=10)
    finally:
        release.set()
        await cancel_pending(tasks)
    assert [response.status_code for response in results] == [200, 204]
    after = await role_state(c.server_id)
    assert_deleted(before | {"default_role_id": replacement}, after, c.default_role_id, c.owner)
    joined = await join(invitation_client, c.outsider, token)
    assert joined.status_code == 201
    membership_id = UUID(joined.json()["membership_id"])
    final = await role_state(c.server_id)
    assigned = [row.role_id for row in final["assignments"] if row.membership_id == membership_id]
    assert assigned == [replacement]
    assert final["access_version"] == after["access_version"] + 1
    extra = [row for row in final["outbox"] if row.id not in {old.id for old in after["outbox"]}]
    assert len(extra) == 1 and extra[0].event_type == "servers.membership_changed.v1"


async def test_preloaded_role_identity_is_refreshed_after_waiting_revision_change(
    runtime_engine, role_community, role_state
):
    c = role_community
    factory = create_session_factory(runtime_engine)
    target = c.roles["Admin"]
    pid = asyncio.get_running_loop().create_future()

    async def stale_session():
        async with factory() as session:
            role = await session.get(Role, target)
            assert role.version == 1
            pid.set_result(await session.scalar(select(func.pg_backend_pid())))
            return await delete_role(
                session, c.owner, c.server_id, target, DeleteRoleRequest(version=1)
            )

    tasks = []
    try:
        async with factory.begin() as holder:
            await holder.scalar(select(Server.id).where(Server.id == c.server_id).with_for_update())
            tasks.append(asyncio.create_task(stale_session()))
            await wait_until_blocked(factory, pid)
            await holder.execute(update(Role).where(Role.id == target).values(version=2))
        committed = await role_state(c.server_id)
        with pytest.raises(HTTPException) as error:
            await asyncio.wait_for(tasks[0], timeout=10)
    finally:
        await cancel_pending(tasks)
    assert error.value.status_code == 409 and error.value.detail == "Role version conflict"
    assert await role_state(c.server_id) == committed
