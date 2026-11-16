"""Server fences serialize tail allocation and force fresh authority after a lock wait.

Committed fixtures and pg_blocking_pids establish overlap. Poll delays yield to the
database; elapsed time is never the evidence that a contender acquired or waited on a lock.
"""

import asyncio
from datetime import UTC, datetime
from uuid import uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy import delete, func, select, update

from app.db.session import create_session_factory
from app.modules.community.models import Membership, RolePermission, Server
from app.modules.community.repository import create_server_atomically
from app.modules.community.roles import create_role
from app.modules.community.schemas import CreateRoleRequest

pytestmark = pytest.mark.integration
BASELINE = ["connect_voice", "create_invites", "send_messages", "speak", "view_channels"]


async def create(factory, server_id, actor, pid):
    async with factory() as session:
        pid.set_result(await session.scalar(select(func.pg_backend_pid())))
        return await create_role(session, actor, server_id, CreateRoleRequest(name="Same"))


async def wait_until_blocked(factory, pid):
    waiting_pid = await asyncio.wait_for(pid, timeout=5)
    async with factory() as observer, asyncio.timeout(5):
        while not await observer.scalar(select(func.pg_blocking_pids(waiting_pid))):
            await asyncio.sleep(0.01)


async def cancel_pending(tasks):
    """Cancel and drain contenders before releasing fixture resources on an assertion failure."""
    for task in tasks:
        if not task.done():
            task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)


async def test_overlapping_equal_name_creates_commit_distinct_complete_tail_roles(
    runtime_engine, role_community, role_state
):
    c = role_community
    factory = create_session_factory(runtime_engine)
    before = await role_state(c.server_id)
    tasks = []
    try:
        async with factory.begin() as holder:
            await holder.scalar(select(Server.id).where(Server.id == c.server_id).with_for_update())
            pids = [asyncio.get_running_loop().create_future() for _ in range(2)]
            tasks = [
                asyncio.create_task(create(factory, c.server_id, c.owner, pid)) for pid in pids
            ]
            await asyncio.gather(*(wait_until_blocked(factory, pid) for pid in pids))
        created = await asyncio.wait_for(asyncio.gather(*tasks), timeout=10)
    finally:
        await cancel_pending(tasks)
    assert len({role.id for role in created}) == 2
    assert sorted(role.hierarchy_position for role in created) == [19, 20]
    assert all(role.permissions == BASELINE and role.version == 1 for role in created)
    after = await role_state(c.server_id)
    assert after["roles"][:-2] == before["roles"]
    for role in created:
        grants = [row.permission for row in after["permissions"] if row.role_id == role.id]
        assert grants == BASELINE
    for key in ["default_role_id", "access_version", "assignments"]:
        assert after[key] == before[key]
    # Each committed create records one live event; the server lock orders them.
    live = [row for row in after["outbox"] if row not in before["outbox"]]
    assert len(after["outbox"]) == len(before["outbox"]) + 2
    assert {row.event_type for row in live} == {"servers.live_dispatch.v1"}
    assert sorted(row.payload["seq"] for row in live) == ["2", "3"]
    assert {row.payload["data"]["role"]["id"] for row in live} == {str(role.id) for role in created}


@pytest.mark.parametrize(
    ("change", "status"),
    [("manage_roles", 403), ("baseline", 403), ("departure", 404), ("suspension", 404)],
)
async def test_committed_change_wins_against_create_waiting_for_server_fence(
    runtime_engine, role_community, role_state, change, status
):
    c = role_community
    factory = create_session_factory(runtime_engine)
    before = await role_state(c.server_id)
    tasks = []
    removed_grant = None
    try:
        async with factory.begin() as holder:
            await holder.scalar(select(Server.id).where(Server.id == c.server_id).with_for_update())
            pid = asyncio.get_running_loop().create_future()
            contender = asyncio.create_task(create(factory, c.server_id, c.manager, pid))
            tasks.append(contender)
            await wait_until_blocked(factory, pid)
            if change in {"manage_roles", "baseline"}:
                removed_grant = (
                    c.roles["Manager"] if change == "manage_roles" else c.roles["Text"],
                    "manage_roles" if change == "manage_roles" else "send_messages",
                )
                await holder.execute(
                    delete(RolePermission).where(
                        RolePermission.role_id == removed_grant[0],
                        RolePermission.permission == removed_grant[1],
                    )
                )
            elif change == "departure":
                await holder.execute(
                    delete(Membership).where(Membership.id == c.memberships[c.manager])
                )
            else:
                await holder.execute(
                    update(Server)
                    .where(Server.id == c.server_id)
                    .values(suspended_at=datetime.now(UTC), suspended_by_user_id=uuid4())
                )
        with pytest.raises(HTTPException) as error:
            await asyncio.wait_for(contender, timeout=10)
        assert error.value.status_code == status
        assert error.value.detail == (
            "Missing required permission" if status == 403 else "Server not found"
        )
    finally:
        await cancel_pending(tasks)
    after = await role_state(c.server_id)
    assert after["roles"] == before["roles"]
    expected_grants = [row for row in before["permissions"] if tuple(row) != removed_grant]
    assert after["permissions"] == expected_grants
    assert after["default_role_id"] == before["default_role_id"]
    assert after["access_version"] == before["access_version"]
    assert after["outbox"] == before["outbox"]


async def test_another_server_can_create_while_one_server_fence_is_held(
    fixture_community_cleanup, runtime_engine, role_community, role_state
):
    c = role_community
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        other = await create_server_atomically(
            session, name="Independent roles", icon_url=None, user_id=c.owner, request_id=uuid4()
        )
        fixture_community_cleanup.add(other.server.id)
    tasks = []
    try:
        async with factory.begin() as holder:
            await holder.scalar(select(Server.id).where(Server.id == c.server_id).with_for_update())
            pid = asyncio.get_running_loop().create_future()
            contender = asyncio.create_task(create(factory, c.server_id, c.owner, pid))
            tasks.append(contender)
            await wait_until_blocked(factory, pid)
            async with factory() as independent:
                result = await asyncio.wait_for(
                    create_role(
                        independent, c.owner, other.server.id, CreateRoleRequest(name="Independent")
                    ),
                    timeout=5,
                )
            assert result.server_id == other.server.id and result.hierarchy_position == 1
            assert result.permissions == BASELINE
        await asyncio.wait_for(contender, timeout=10)
    finally:
        await cancel_pending(tasks)
    state = await role_state(other.server.id)
    assert len(state["roles"]) == 2
