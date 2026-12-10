"""Real endpoint ordering under PostgreSQL's shared server fence (CA1–CA2).

Lock probes wrap existing adapters and still acquire real PostgreSQL locks.
pg_blocking_pids establishes overlap; all waits are bounded and contenders drained.
Deletion contenders use the real DIS-190 command and share selection's fence.
"""

import asyncio
from datetime import UTC, datetime
from urllib.parse import parse_qs, urlsplit
from uuid import UUID

import pytest
from fastapi import HTTPException
from sqlalchemy import delete, func, select, update

from app.db.session import create_session_factory
from app.modules.community import role_repository
from app.modules.community.models import (
    Invitation,
    Membership,
    MembershipRole,
    RolePermission,
    Server,
)
from app.modules.community.repository import SqlAlchemyInvitationRepository
from app.modules.community.roles import delete_role
from app.modules.community.schemas import DeleteRoleRequest

pytestmark = pytest.mark.integration


async def choose(client, c, actor, target):
    return await client.put(
        f"/api/v1/servers/{c.server_id}/default-role",
        headers={"X-Discordia-User-Id": str(actor)},
        json={"role_id": str(target)},
    )


async def invitation(client, c):
    response = await client.post(
        f"/api/v1/servers/{c.server_id}/invitations",
        headers={"X-Discordia-User-Id": str(c.owner)},
        json={},
    )
    assert response.status_code == 201
    return (
        UUID(response.json()["invitation"]["id"]),
        parse_qs(urlsplit(response.json()["invite_url"]).fragment)["token"][0],
    )


async def join(client, actor, token):
    return await client.post(
        "/api/v1/servers/invitations/redeem",
        headers={"X-Discordia-User-Id": str(actor)},
        json={"token": token},
    )


def probe_selection_lock(monkeypatch, pids, *, held=None, release=None):
    """Observe backend IDs and optionally hold the first real acquired fence."""
    original = role_repository.lock_server
    captures = iter(pids)

    async def observed(session, server_id):
        pid = next(captures)
        pid.set_result(await session.scalar(select(func.pg_backend_pid())))
        server = await original(session, server_id)
        if held is not None and pid is pids[0]:
            held.set()
            await asyncio.wait_for(release.wait(), timeout=10)
        return server

    monkeypatch.setattr(role_repository, "lock_server", observed)


async def wait_until_blocked(factory, pid):
    backend = await asyncio.wait_for(pid, timeout=5)
    async with factory() as observer, asyncio.timeout(5):
        while not await observer.scalar(select(func.pg_blocking_pids(backend))):
            await asyncio.sleep(0.01)


async def cancel_pending(tasks):
    for task in tasks:
        if not task.done():
            task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)


@pytest.mark.parametrize("first", ["selection", "join"])
async def test_selection_and_real_join_observe_one_complete_default_in_both_orders(
    invitation_client,
    role_community,
    role_state,
    default_role_candidate,
    runtime_engine,
    monkeypatch,
    first,
):
    c = role_community
    target = await default_role_candidate(c)
    invitation_id, token = await invitation(invitation_client, c)
    before = await role_state(c.server_id)
    factory = create_session_factory(runtime_engine)
    held, release = asyncio.Event(), asyncio.Event()
    selection_pid, join_pid = [asyncio.get_running_loop().create_future() for _ in range(2)]
    probe_selection_lock(
        monkeypatch,
        [selection_pid],
        held=held if first == "selection" else None,
        release=release,
    )
    original = SqlAlchemyInvitationRepository.lock_server

    async def observed_join(self, server_id):
        join_pid.set_result(await self._session.scalar(select(func.pg_backend_pid())))
        server = await original(self, server_id)
        if first == "join":
            held.set()
            await asyncio.wait_for(release.wait(), timeout=10)
        return server

    monkeypatch.setattr(SqlAlchemyInvitationRepository, "lock_server", observed_join)
    tasks = []
    try:
        first_task = asyncio.create_task(
            choose(invitation_client, c, c.owner, target)
            if first == "selection"
            else join(invitation_client, c.outsider, token)
        )
        tasks.append(first_task)
        await asyncio.wait_for(held.wait(), timeout=5)
        second_task = asyncio.create_task(
            join(invitation_client, c.outsider, token)
            if first == "selection"
            else choose(invitation_client, c, c.owner, target)
        )
        tasks.append(second_task)
        await wait_until_blocked(factory, join_pid if first == "selection" else selection_pid)
        release.set()
        results = await asyncio.wait_for(asyncio.gather(*tasks), timeout=10)
    finally:
        release.set()
        await cancel_pending(tasks)
    selected, joined = results if first == "selection" else results[::-1]
    assert selected.status_code == 200 and selected.json()["id"] == str(target)
    assert selected.json()["is_default"] is True and joined.status_code == 201
    membership_id = UUID(joined.json()["membership_id"])
    expected = target if first == "selection" else c.default_role_id
    async with factory() as session:
        assignments = list(
            await session.scalars(
                select(MembershipRole.role_id).where(MembershipRole.membership_id == membership_id)
            )
        )
        assert assignments == [expected]
        assert (await session.get(Invitation, invitation_id)).use_count == 1
        assert (
            await session.scalar(
                select(func.count())
                .select_from(Membership)
                .where(Membership.server_id == c.server_id, Membership.user_id == c.outsider)
            )
            == 1
        )
    after = await role_state(c.server_id)
    assert after["default_role_id"] == target
    assert after["roles"] == before["roles"] and after["permissions"] == before["permissions"]
    existing_assignments = [
        row for row in after["assignments"] if row.membership_id != membership_id
    ]
    assert existing_assignments == before["assignments"]
    assert after["access_version"] == before["access_version"] + 1
    added = [row for row in after["outbox"] if row.id not in {old.id for old in before["outbox"]}]
    assert len(added) == 1 and added[0].event_type == "servers.membership_changed.v1"
    assert added[0].payload["membership_id"] == str(membership_id)
    assert added[0].payload["access_version"] == after["access_version"]


async def test_competing_selections_commit_in_fence_order_without_version_or_event_changes(
    invitation_client,
    role_community,
    role_state,
    default_role_candidate,
    runtime_engine,
    monkeypatch,
):
    c = role_community
    targets = [
        await default_role_candidate(c, []),
        await default_role_candidate(c, ["view_channels"]),
    ]
    before = await role_state(c.server_id)
    factory = create_session_factory(runtime_engine)
    held, release = asyncio.Event(), asyncio.Event()
    pids = [asyncio.get_running_loop().create_future() for _ in range(2)]
    probe_selection_lock(monkeypatch, pids, held=held, release=release)
    tasks = []
    try:
        tasks.append(asyncio.create_task(choose(invitation_client, c, c.owner, targets[0])))
        await asyncio.wait_for(held.wait(), timeout=5)
        tasks.append(asyncio.create_task(choose(invitation_client, c, c.owner, targets[1])))
        await wait_until_blocked(factory, pids[1])
        release.set()
        results = await asyncio.wait_for(asyncio.gather(*tasks), timeout=10)
    finally:
        release.set()
        await cancel_pending(tasks)
    for response, target, grants in zip(results, targets, [[], ["view_channels"]], strict=True):
        assert response.status_code == 200
        assert response.json()["id"] == str(target) and response.json()["is_default"] is True
        assert response.json()["permissions"] == grants and response.json()["version"] == 1
    after = await role_state(c.server_id)
    assert after == before | {"default_role_id": targets[1]}
    catalog = await invitation_client.get(
        f"/api/v1/servers/{c.server_id}/roles",
        headers={"X-Discordia-User-Id": str(c.member)},
    )
    assert catalog.status_code == 200
    assert [role["id"] for role in catalog.json()["roles"] if role["is_default"]] == [
        str(targets[1])
    ]


@pytest.mark.parametrize(
    ("change", "status"),
    [
        ("departure", 404),
        ("suspension", 404),
        ("management", 403),
        ("actor_grant", 403),
        ("target_ceiling", 403),
    ],
)
@pytest.mark.parametrize("replay", [False, True])
async def test_waiting_selection_rechecks_membership_suspension_authority_and_target_ceiling(
    invitation_client,
    role_community,
    role_state,
    default_role_candidate,
    runtime_engine,
    monkeypatch,
    change,
    status,
    replay,
):
    c = role_community
    target = await default_role_candidate(c, ["view_channels"])
    if replay:
        assert (await choose(invitation_client, c, c.owner, target)).status_code == 200
    before = await role_state(c.server_id)
    factory = create_session_factory(runtime_engine)
    pid = asyncio.get_running_loop().create_future()
    probe_selection_lock(monkeypatch, [pid])
    tasks = []
    try:
        async with factory.begin() as holder:
            await holder.scalar(select(Server.id).where(Server.id == c.server_id).with_for_update())
            tasks.append(asyncio.create_task(choose(invitation_client, c, c.manager, target)))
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
    assert response.status_code == status
    assert response.json() == {
        "detail": "Server not found" if status == 404 else "Missing required permission"
    }
    assert response.headers["Cache-Control"] == "no-store"
    assert committed["default_role_id"] == before["default_role_id"]
    assert committed["roles"] == before["roles"]
    assert committed["access_version"] == before["access_version"]
    assert committed["outbox"] == before["outbox"]
    assert await role_state(c.server_id) == committed


async def test_candidate_deletion_committed_ahead_of_waiting_selection_returns_role_404(
    invitation_client,
    role_community,
    role_state,
    default_role_candidate,
    runtime_engine,
    monkeypatch,
):
    c = role_community
    target = await default_role_candidate(c, [])
    factory = create_session_factory(runtime_engine)
    tasks = []
    held, release = asyncio.Event(), asyncio.Event()
    deletion_pid, selection_pid = [asyncio.get_running_loop().create_future() for _ in range(2)]
    # The deletion service acquires the first real fence; selection then waits.
    probe_selection_lock(monkeypatch, [deletion_pid, selection_pid], held=held, release=release)
    try:
        tasks.append(asyncio.create_task(delete_with_fence(factory, c, target)))
        await asyncio.wait_for(held.wait(), timeout=5)
        tasks.append(asyncio.create_task(choose(invitation_client, c, c.owner, target)))
        await wait_until_blocked(factory, selection_pid)
        release.set()
        await asyncio.wait_for(tasks[0], timeout=10)
        committed = await role_state(c.server_id)
        response = await asyncio.wait_for(tasks[1], timeout=10)
    finally:
        release.set()
        await cancel_pending(tasks)
    assert response.status_code == 404 and response.json() == {"detail": "Role not found"}
    assert response.headers["Cache-Control"] == "no-store"
    assert committed["default_role_id"] == c.default_role_id
    assert target not in {row.id for row in committed["roles"]}
    assert await role_state(c.server_id) == committed


async def delete_with_fence(factory, community, target):
    async with factory() as session:
        return await delete_role(
            session, community.owner, community.server_id, target, DeleteRoleRequest(version=1)
        )


async def test_selection_committed_ahead_of_waiting_deletion_keeps_protected_default(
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
    selection_pid, deletion_pid = [asyncio.get_running_loop().create_future() for _ in range(2)]
    probe_selection_lock(monkeypatch, [selection_pid, deletion_pid], held=held, release=release)
    tasks = []
    try:
        tasks.append(asyncio.create_task(choose(invitation_client, c, c.owner, target)))
        await asyncio.wait_for(held.wait(), timeout=5)
        tasks.append(asyncio.create_task(delete_with_fence(factory, c, target)))
        await wait_until_blocked(factory, deletion_pid)
        release.set()
        response = await asyncio.wait_for(tasks[0], timeout=10)
        assert response.status_code == 200
        with pytest.raises(HTTPException) as error:
            await asyncio.wait_for(tasks[1], timeout=10)
        assert error.value.status_code == 409
        assert error.value.detail == "Default role cannot be deleted"
    finally:
        release.set()
        await cancel_pending(tasks)
    assert await role_state(c.server_id) == before | {"default_role_id": target}
