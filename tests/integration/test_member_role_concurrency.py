"""Observe real PostgreSQL waits, serial pair transitions and post-wait authority.

Every contender owns a separate committed session. pg_blocking_pids, rather
than elapsed sleeps, proves it is waiting behind the server fence. Contenders
are cancelled and drained even when an assertion fails.
"""

import asyncio
from datetime import UTC, datetime
from uuid import uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy import delete, func, select, update

from app.db.session import create_session_factory
from app.modules.community import roles
from app.modules.community.models import Membership, RolePermission, Server

pytestmark = pytest.mark.integration


async def contender(factory, c, actor, target, role, method, pid):
    async with factory() as session:
        pid.set_result(await session.scalar(select(func.pg_backend_pid())))
        operation = roles.assign_role if method == "PUT" else roles.remove_role
        return await operation(session, actor, c.server_id, target, role)


async def observe_wait(factory, pids, blocker):
    """Record each wait and connect known queued contenders to the held server fence.

    PostgreSQL can name another queued contender as a direct blocker. Follow
    only the observed relations among our independent backend IDs to the known
    holder; an unrelated wait or a sleep alone cannot satisfy this oracle.
    """
    waiting_pids = await asyncio.gather(*(asyncio.wait_for(pid, timeout=5) for pid in pids))
    assert len(set(waiting_pids)) == len(pids)
    assert blocker not in waiting_pids
    async with factory() as observer, asyncio.timeout(5):
        while True:
            relations = {
                pid: tuple(await observer.scalar(select(func.pg_blocking_pids(pid))))
                for pid in waiting_pids
            }
            connected = {blocker}
            for _ in waiting_pids:
                connected.update(
                    pid for pid, blockers in relations.items() if connected.intersection(blockers)
                )
            if set(waiting_pids) <= connected:
                return relations
            await asyncio.sleep(0.01)


async def drain(tasks):
    for task in tasks:
        if not task.done():
            task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)


async def overlap(factory, c, operations):
    tasks = []
    try:
        async with factory.begin() as holder:
            blocker = await holder.scalar(select(func.pg_backend_pid()))
            await holder.scalar(select(Server.id).where(Server.id == c.server_id).with_for_update())
            pids = [asyncio.get_running_loop().create_future() for _ in operations]
            tasks = [
                asyncio.create_task(contender(factory, c, actor, target, role, method, pid))
                for (actor, target, role, method), pid in zip(operations, pids, strict=True)
            ]
            observed = await observe_wait(factory, pids, blocker)
            assert len(observed) == len(operations)
            assert all(observed.values())
        return await asyncio.wait_for(asyncio.gather(*tasks), timeout=10)
    finally:
        await drain(tasks)


@pytest.mark.parametrize("method", ["PUT", "DELETE"])
async def test_identical_overlapping_commands_change_one_pair_once(
    runtime_engine, assignment_community, assignment_state, method
):
    c = assignment_community
    factory = create_session_factory(runtime_engine)
    target, role = c.memberships[c.named_admin], c.default_role_id
    if method == "DELETE":
        async with factory() as session:
            await roles.assign_role(session, c.owner, c.server_id, target, role)
    before = await assignment_state(c.server_id)
    results = await overlap(factory, c, [(c.owner, target, role, method)] * 2)
    after = await assignment_state(c.server_id)
    assert all(r.assigned is (method == "PUT") for r in results)
    assert {r.access_version for r in results} == {before["access_version"] + 1}
    assert after["access_version"] == before["access_version"] + 1
    assert len(after["intents"]) == len(before["intents"]) + 1
    assert after["intents"][-1].access_version == after["access_version"]
    pair = [row for row in after["assignments"] if tuple(row[:2]) == (target, role)]
    assert len(pair) == int(method == "PUT")
    if pair:
        assert pair[0].assigned_by_user_id == c.owner
    for key in ("roles", "permissions", "default_role_id", "memberships"):
        assert after[key] == before[key]


@pytest.mark.parametrize("method", ["PUT", "DELETE"])
async def test_distinct_overlapping_pairs_receive_distinct_sequential_counters(
    runtime_engine, assignment_community, assignment_state, method
):
    c = assignment_community
    factory = create_session_factory(runtime_engine)
    target = c.memberships[c.named_admin]
    selected = [c.default_role_id, c.roles["Text"]]
    if method == "DELETE":
        for role in selected:
            async with factory() as session:
                await roles.assign_role(session, c.owner, c.server_id, target, role)
    before = await assignment_state(c.server_id)
    results = await overlap(factory, c, [(c.owner, target, role, method) for role in selected])
    after = await assignment_state(c.server_id)
    expected = [before["access_version"] + 1, before["access_version"] + 2]
    assert sorted(r.access_version for r in results) == expected
    assert after["access_version"] == expected[-1]
    assert [
        event.access_version for event in after["intents"][len(before["intents"]) :]
    ] == expected
    assert len(after["intents"]) == len(before["intents"]) + 2
    actual = {row.role_id for row in after["assignments"] if row.membership_id == target}
    assert actual.intersection(selected) == (set(selected) if method == "PUT" else set())
    for key in ("roles", "permissions", "default_role_id", "memberships"):
        assert after[key] == before[key]


@pytest.mark.parametrize("initially_assigned", [False, True])
async def test_conflicting_grant_removal_follow_observed_serial_transition_order(
    runtime_engine, assignment_community, assignment_state, initially_assigned
):
    c = assignment_community
    factory = create_session_factory(runtime_engine)
    target, role = c.memberships[c.named_admin], c.default_role_id
    if initially_assigned:
        async with factory() as session:
            await roles.assign_role(session, c.owner, c.server_id, target, role)
    before = await assignment_state(c.server_id)
    grant, removal = await overlap(
        factory, c, [(c.owner, target, role, "PUT"), (c.owner, target, role, "DELETE")]
    )
    after = await assignment_state(c.server_id)
    # A first checked no-op keeps the base counter; the following real change advances.
    # If both commands are real, their distinct counters identify the serial order.
    counters = [grant.access_version, removal.access_version]
    transitions = max(counters) - before["access_version"]
    assert transitions in {1, 2}
    assert len(set(counters)) == 2
    assert min(counters) == before["access_version"] + int(transitions == 2)
    assert grant.assigned is True and removal.assigned is False
    present = grant.access_version > removal.access_version
    if transitions == 1:
        assert present is not initially_assigned
    else:
        assert present is initially_assigned
    assert any(tuple(row[:2]) == (target, role) for row in after["assignments"]) is present
    assert after["access_version"] == max(counters)
    events = after["intents"][len(before["intents"]) :]
    assert [e.access_version for e in events] == list(
        range(before["access_version"] + 1, after["access_version"] + 1)
    )
    assert all(e.published_at is None and e.payload["actor_id"] == str(c.owner) for e in events)


@pytest.mark.parametrize("method", ["PUT", "DELETE"])
@pytest.mark.parametrize(
    ("change", "detail"),
    [
        ("management", "Missing required permission"),
        ("ceiling", "Missing required permission"),
        ("actor_departure", "Server not found"),
        ("target_departure", "Member not found"),
        ("suspension", "Server not found"),
    ],
)
async def test_writer_commits_before_waiter_rechecks_even_a_would_be_noop(
    runtime_engine, assignment_community, assignment_state, method, change, detail
):
    c = assignment_community
    factory = create_session_factory(runtime_engine)
    target, role = c.memberships[c.named_admin], c.default_role_id
    if method == "PUT":
        async with factory() as session:
            await roles.assign_role(session, c.owner, c.server_id, target, role)
    before = await assignment_state(c.server_id)
    tasks = []
    try:
        async with factory.begin() as holder:
            blocker = await holder.scalar(select(func.pg_backend_pid()))
            await holder.scalar(select(Server.id).where(Server.id == c.server_id).with_for_update())
            pid = asyncio.get_running_loop().create_future()
            pending = asyncio.create_task(
                contender(factory, c, c.manager, target, role, method, pid)
            )
            tasks.append(pending)
            await observe_wait(factory, [pid], blocker)
            if change == "management":
                await holder.execute(
                    delete(RolePermission).where(
                        RolePermission.role_id == c.roles["Manager"],
                        RolePermission.permission == "manage_roles",
                    )
                )
            elif change == "ceiling":
                holder.add(RolePermission(role_id=role, permission="ban_members"))
            elif change in {"actor_departure", "target_departure"}:
                departed = c.memberships[c.manager] if change == "actor_departure" else target
                await holder.execute(delete(Membership).where(Membership.id == departed))
            else:
                await holder.execute(
                    update(Server)
                    .where(Server.id == c.server_id)
                    .values(suspended_at=datetime.now(UTC), suspended_by_user_id=uuid4())
                )
        with pytest.raises(HTTPException) as error:
            await asyncio.wait_for(pending, timeout=10)
        assert error.value.status_code == (403 if "permission" in detail.lower() else 404)
        assert error.value.detail == detail
    finally:
        await drain(tasks)
    after = await assignment_state(c.server_id)
    for key in ("roles", "default_role_id", "access_version", "outbox", "intents"):
        assert after[key] == before[key]
    expected_assignments = before["assignments"]
    expected_memberships = before["memberships"]
    if change in {"actor_departure", "target_departure"}:
        departed = c.memberships[c.manager] if change == "actor_departure" else target
        expected_assignments = [
            row for row in expected_assignments if row.membership_id != departed
        ]
        expected_memberships = [row for row in expected_memberships if row.id != departed]
    assert after["assignments"] == expected_assignments
    assert after["memberships"] == expected_memberships
    expected_grants = {tuple(row) for row in before["permissions"]}
    if change == "management":
        expected_grants.remove((c.roles["Manager"], "manage_roles"))
    elif change == "ceiling":
        expected_grants.add((role, "ban_members"))
    assert {tuple(row) for row in after["permissions"]} == expected_grants
