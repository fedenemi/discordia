"""Independent sessions prove request snapshots, query bounds and connection cleanup.

Synchronization occurs after a real session data-query boundary. The service
receives an ordinary AsyncSession API; no production callback or artificial
sleep race is required. Contenders are always released and drained on failure.
"""

import asyncio
import importlib
from datetime import timedelta
from uuid import uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy import delete, event, func, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from app.db.session import create_session_factory
from app.modules.community import repository
from app.modules.community.models import (
    MemberMute,
    Membership,
    MembershipRole,
    Role,
    RolePermission,
    Server,
)
from tests.integration.test_member_reads import denied, read

pytestmark = pytest.mark.integration


@pytest.mark.parametrize("endpoint", ["members", "roles"])
async def test_one_request_keeps_actor_identity_ownership_assignments_version_and_grants(
    runtime_engine,
    invitation_client,
    assignment_community,
    assignment_state,
    endpoint,
):
    reads = importlib.import_module("app.modules.community.member_reads")
    c = assignment_community
    factory = create_session_factory(runtime_engine)
    target = c.memberships[c.named_admin]
    before = await assignment_state(c.server_id)
    reached, resume = asyncio.Event(), asyncio.Event()
    observed = {}

    class PausedSession(AsyncSession):
        async def execute(self, statement, *args, **kwargs):
            result = await super().execute(statement, *args, **kwargs)
            sql = str(statement).lower()
            if (
                not reached.is_set()
                and getattr(statement, "is_select", False)
                and ("servers" in sql or "memberships" in sql)
            ):
                observed["isolation"] = await super().scalar(text("SHOW transaction_isolation"))
                observed["read_only"] = await super().scalar(text("SHOW transaction_read_only"))
                reached.set()
                await resume.wait()
            return result

    async def pending_read():
        async with PausedSession(runtime_engine, expire_on_commit=False) as session:
            if endpoint == "roles":
                result = await reads.read_member_roles(session, c.manager, c.server_id, target)
            else:
                result = await reads.list_role_management_members(session, c.manager, c.server_id)
            assert not session.in_transaction()
            return result.model_dump(mode="json")

    pending = asyncio.create_task(pending_read())
    try:
        await asyncio.wait_for(reached.wait(), timeout=5)
        async with factory.begin() as writer:
            await writer.execute(
                delete(Membership).where(Membership.id == c.memberships[c.manager])
            )
            await writer.execute(
                update(Membership).where(Membership.id == target).values(user_id=uuid4())
            )
            writer.add(RolePermission(role_id=c.roles["Admin"], permission="ban_members"))
            writer.add(
                MembershipRole(
                    server_id=c.server_id, membership_id=target, role_id=c.default_role_id
                )
            )
            await writer.execute(
                update(Server)
                .where(Server.id == c.server_id)
                .values(
                    access_version=Server.access_version + 1,
                    owner_membership_id=target,
                )
            )
        resume.set()
        body = await asyncio.wait_for(pending, timeout=5)
    finally:
        resume.set()
        if not pending.done():
            pending.cancel()
        await asyncio.gather(pending, return_exceptions=True)
    assert observed == {"isolation": "repeatable read", "read_only": "on"}
    assert body["access_version"] == str(before["access_version"])
    if endpoint == "roles":
        original_target_user_id = body["user_id"]
        assert body["membership_id"] == str(target) and original_target_user_id == str(
            c.named_admin
        )
        assert body["assigned_role_ids"] == [str(c.roles["Admin"])]
        p = body["permission_presentation"]
        assert p["is_owner"] is False and p["explicit_grants"] == []
    else:
        assert {m["membership_id"] for m in body["members"]} == {
            str(m) for m in c.memberships.values()
        }
        original_target_user_id = next(
            m["user_id"] for m in body["members"] if m["membership_id"] == str(target)
        )
        assert original_target_user_id == str(c.named_admin)
    await denied(invitation_client, c, target, c.manager, 404, "Server not found")
    fresh = await read(invitation_client, c, target, c.administrator)
    assert fresh["access_version"] == str(before["access_version"] + 1)
    assert fresh["user_id"] != original_target_user_id
    assert fresh["permission_presentation"]["is_owner"] is True
    assert "ban_members" in fresh["permission_presentation"]["explicit_grants"]


@pytest.mark.parametrize("endpoint", ["members", "roles"])
async def test_interpage_mutation_conflicts_and_actor_loss_wins_over_target_disclosure(
    runtime_engine,
    invitation_client,
    assignment_community,
    endpoint,
):
    c = assignment_community
    target = None if endpoint == "members" else c.memberships[c.manager]
    page = await read(invitation_client, c, target, c.manager, limit=1)
    result = await invitation_client.put(
        f"/api/v1/servers/{c.server_id}/members/{c.memberships[c.named_admin]}/roles/{c.default_role_id}",
        headers={"X-Discordia-User-Id": str(c.owner)},
    )
    assert result.status_code == 200
    await denied(
        invitation_client,
        c,
        target,
        c.manager,
        409,
        "Member read version conflict",
        cursor=page["next_cursor"],
    )
    async with create_session_factory(runtime_engine).begin() as writer:
        await writer.execute(
            delete(RolePermission).where(
                RolePermission.role_id == c.roles["Manager"],
                RolePermission.permission == "manage_roles",
            )
        )
    await denied(
        invitation_client,
        c,
        None if target is None else uuid4(),
        c.manager,
        403,
        "Missing required permission",
        cursor=page["next_cursor"],
    )


async def test_natural_mute_expiry_changes_presentation_with_equal_version(
    runtime_engine,
    invitation_client,
    assignment_community,
):
    c = assignment_community
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as writer:
        now = await writer.scalar(select(func.clock_timestamp()))
        expiry = now + timedelta(seconds=5)
        writer.add(
            MemberMute(
                server_id=c.server_id,
                membership_id=c.memberships[c.manager],
                created_by_user_id=c.owner,
                request_id=uuid4(),
                created_at=now,
                expires_at=expiry,
            )
        )
    first = await read(invitation_client, c, c.memberships[c.manager], limit=1)
    assert first["permission_presentation"]["restricted_permissions"] == ["send_messages", "speak"]
    # Observe the PostgreSQL clock itself, rather than assuming a sleep elapsed.
    async with factory() as observer, asyncio.timeout(10):
        while (await observer.scalar(select(func.clock_timestamp()))) < expiry:
            pass
    next_page = await read(
        invitation_client, c, c.memberships[c.manager], limit=1, cursor=first["next_cursor"]
    )
    p = next_page["permission_presentation"]
    assert next_page["access_version"] == first["access_version"]
    assert p["restricted_permissions"] == [] and p["mute_expires_at"] is None
    assert p["eligibility"]["send_messages"] is True and p["eligibility"]["speak"] is True
    assert p["evaluated_at"] > first["permission_presentation"]["evaluated_at"]


async def test_membership_and_role_page_queries_do_not_grow_with_page_length(
    runtime_engine,
    invitation_client,
    assignment_community,
):
    c = assignment_community
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as writer:
        for i in range(110):
            m = Membership(server_id=c.server_id, user_id=uuid4())
            r = Role(server_id=c.server_id, name=f"Bounded grant {i}", hierarchy_position=100 + i)
            writer.add_all([m, r])
            await writer.flush()
            writer.add(
                MembershipRole(
                    server_id=c.server_id, membership_id=c.memberships[c.manager], role_id=r.id
                )
            )
            writer.add(RolePermission(role_id=r.id, permission="view_channels"))
    statements = []

    def record(connection, cursor, statement, parameters, context, executemany):
        statements.append(statement)

    event.listen(runtime_engine.sync_engine, "before_cursor_execute", record)
    try:
        for target in (None, c.memberships[c.manager]):
            counts = []
            for limit in (1, 100):
                statements.clear()
                result = await read(invitation_client, c, target, limit=limit)
                rows = result["members"] if target is None else result["assigned_role_ids"]
                assert len(rows) == limit
                counts.append(len(statements))
                assert not any("for update" in sql.lower() for sql in statements)
                assert not any(
                    sql.lstrip().lower().startswith(("insert", "update", "delete"))
                    for sql in statements
                )
            assert counts[0] == counts[1] and counts[1] <= 15
    finally:
        event.remove(runtime_engine.sync_engine, "before_cursor_execute", record)

    class ObservedSession(AsyncSession):
        async def execute(self, statement, *args, **kwargs):
            result = await super().execute(statement, *args, **kwargs)
            if "role_permissions" in str(statement):
                frozen = result.freeze()
                assert len(frozen.data) <= 10, "Grant rows must be deduplicated in PostgreSQL"
                return frozen()
            return result

    async with ObservedSession(runtime_engine) as session:
        _, grants = await repository.get_effective_permissions(session, c.server_id, c.manager)
    assert "view_channels" in grants and len(grants) <= 10


@pytest.mark.parametrize("outcome", ["success", "error", "cancellation"])
async def test_snapshot_cleanup_returns_connection_and_restores_default_transaction(
    integration_database,
    assignment_community,
    outcome,
):
    reads = importlib.import_module("app.modules.community.member_reads")
    c = assignment_community
    engine = create_async_engine(
        integration_database.runtime.database.url,
        pool_size=1,
        max_overflow=0,
        pool_timeout=1,
        hide_parameters=True,
    )
    reached, resume = asyncio.Event(), asyncio.Event()

    class CancelSession(AsyncSession):
        async def execute(self, statement, *args, **kwargs):
            result = await super().execute(statement, *args, **kwargs)
            if outcome == "cancellation" and getattr(statement, "is_select", False):
                reached.set()
                await resume.wait()
            return result

    try:
        async with CancelSession(engine, expire_on_commit=False) as session:
            if outcome == "success":
                await reads.read_member_roles(
                    session, c.owner, c.server_id, c.memberships[c.manager]
                )
            elif outcome == "error":
                with pytest.raises(HTTPException):
                    await reads.read_member_roles(session, c.owner, c.server_id, uuid4())
            else:
                pending = asyncio.create_task(
                    reads.read_member_roles(
                        session,
                        c.owner,
                        c.server_id,
                        c.memberships[c.manager],
                    )
                )
                try:
                    await asyncio.wait_for(reached.wait(), timeout=5)
                    pending.cancel()
                    with pytest.raises(asyncio.CancelledError):
                        await pending
                finally:
                    resume.set()
                    if not pending.done():
                        pending.cancel()
                    await asyncio.gather(pending, return_exceptions=True)
            assert not session.in_transaction()
            assert engine.sync_engine.pool.checkedout() == 0
        async with create_session_factory(engine).begin() as fresh:
            assert await fresh.scalar(text("SHOW transaction_isolation")) == "read committed"
            assert await fresh.scalar(text("SHOW transaction_read_only")) == "off"
            # A real write in the reused connection proves read-only state was operation-scoped.
            await fresh.execute(
                update(Server).where(Server.id == c.server_id).values(name=Server.name)
            )
    finally:
        await engine.dispose()
