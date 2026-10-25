"""Verify truthful membership stocks through PostgreSQL and existing HTTP commands."""

import asyncio
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import uuid4

import pytest
import pytest_asyncio
from sqlalchemy import delete, insert, select, text, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core import health
from app.core.metrics import MetricPeriod
from app.db.session import create_session_factory
from app.modules.community.models import Membership, Server, ServerMembershipDay, ServerMetricsState
from app.modules.community.repository import create_server_atomically
from app.modules.community.server_metrics_repository import (
    read_membership_days,
    stage_membership_count,
)
from tests.integration.test_add_reactions_migration import _run_migration
from tests.integration.test_invitation_redemption import create_invitation, identity, redeem

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture
async def growth_community(runtime_engine, fixture_community_cleanup):
    factory = create_session_factory(runtime_engine)
    owner = uuid4()
    async with factory.begin() as session:
        created = await create_server_atomically(
            session, name="Growth study", icon_url=None, user_id=owner, request_id=uuid4()
        )
        fixture_community_cleanup.add(created.server.id)
    return SimpleNamespace(server_id=created.server.id, owner=owner, factory=factory)


async def growth(client, c, actor=None):
    response = await client.get(
        f"/api/v1/servers/{c.server_id}/metrics", headers=identity(actor or c.owner)
    )
    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "no-store"
    return response.json()["total_members"]


async def test_join_leave_rejoin_ban_replays_and_owner_are_counted(
    invitation_client, growth_community
):
    c, client = growth_community, invitation_client
    assert (await growth(client, c))["count"] == 1
    _, token = await create_invitation(client, c)
    member = uuid4()
    joined = await redeem(client, member, token)
    assert joined.status_code == 201
    assert (await redeem(client, member, token)).status_code == 200
    assert (await growth(client, c))["count"] == 2
    path = f"/api/v1/servers/{c.server_id}/membership/{joined.json()['membership_id']}"
    for _ in range(2):
        assert (await client.delete(path, headers=identity(member))).status_code == 204
    assert (await growth(client, c))["count"] == 1
    assert (await redeem(client, member, token)).status_code == 201
    assert (await growth(client, c))["count"] == 2
    body = {"user_id": str(member), "request_id": str(uuid4())}
    for expected in (201, 200):
        result = await client.post(
            f"/api/v1/servers/{c.server_id}/bans", headers=identity(c.owner), json=body
        )
        assert result.status_code == expected
    result = await growth(client, c)
    assert result["count"] == result["daily"][-1]["count"] == 1
    assert all(day["count"] is None for day in result["daily"][:-1])
    denied = await client.get(f"/api/v1/servers/{c.server_id}/metrics", headers=identity(member))
    assert denied.status_code == 404


async def test_concurrent_joins_and_transaction_rollback(invitation_client, growth_community):
    c = growth_community
    _, token = await create_invitation(invitation_client, c)
    results = await asyncio.gather(*(redeem(invitation_client, uuid4(), token) for _ in range(4)))
    assert [result.status_code for result in results] == [201] * 4
    assert (await growth(invitation_client, c))["count"] == 5
    async with c.factory() as session, session.begin():
        await session.scalar(select(Server.id).where(Server.id == c.server_id).with_for_update())
        session.add(Membership(server_id=c.server_id, user_id=uuid4()))
        await stage_membership_count(session, c.server_id)
        assert (
            await session.scalar(
                select(ServerMembershipDay.member_count).where(
                    ServerMembershipDay.server_id == c.server_id
                )
            )
            == 6
        )
        await session.rollback()
    assert (await growth(invitation_client, c))["count"] == 5


async def test_carry_forward_partial_cutover_and_unknown_history(
    integration_database, growth_community
):
    c = growth_community
    engine = create_async_engine(integration_database.migration.url)
    today = datetime.now(UTC).date()
    start = today - timedelta(days=5)
    cutover = datetime.combine(start + timedelta(days=1), datetime.min.time(), UTC) + timedelta(
        hours=12
    )
    try:
        async with engine.connect() as connection:
            transaction = await connection.begin()
            try:
                await connection.execute(
                    update(ServerMetricsState).values(membership_started_at=cutover)
                )
                await connection.execute(
                    update(Server).where(Server.id == c.server_id).values(created_at=cutover)
                )
                await connection.execute(
                    delete(ServerMembershipDay).where(ServerMembershipDay.server_id == c.server_id)
                )
                await connection.execute(
                    insert(ServerMembershipDay),
                    [
                        {
                            "server_id": c.server_id,
                            "day": start + timedelta(days=1),
                            "member_count": 100,
                        },
                        {
                            "server_id": c.server_id,
                            "day": start + timedelta(days=3),
                            "member_count": 103,
                        },
                        {"server_id": c.server_id, "day": today, "member_count": 98},
                    ],
                )
                factory = async_sessionmaker(connection, join_transaction_mode="create_savepoint")
                async with factory() as session:
                    coverage, counts = await read_membership_days(
                        session, c.server_id, MetricPeriod(start, today, datetime.now(UTC))
                    )
                    assert coverage == cutover
                    assert [counts.get(start + timedelta(days=i)) for i in range(6)] == [
                        None,
                        100,
                        100,
                        103,
                        103,
                        98,
                    ]
                    _, later = await read_membership_days(
                        session,
                        c.server_id,
                        MetricPeriod(today - timedelta(days=1), today, datetime.now(UTC)),
                    )
                    assert list(later.values()) == [103, 98]
            finally:
                await transaction.rollback()
    finally:
        await engine.dispose()


async def test_migration_seeds_actual_members_and_refuses_history_loss(
    integration_database, growth_community, runtime_engine
):
    c = growth_community
    async with c.factory.begin() as session:
        await session.execute(
            delete(ServerMembershipDay).where(ServerMembershipDay.server_id == c.server_id)
        )
        session.add(Membership(server_id=c.server_id, user_id=uuid4()))
    try:
        result = _run_migration(integration_database, "downgrade", "0012_server_metrics")
        assert result.returncode == 0, result.stderr
        result = _run_migration(integration_database, "upgrade", "head")
        assert result.returncode == 0, result.stderr
        async with c.factory() as session:
            assert (
                await session.scalar(
                    select(ServerMembershipDay.member_count).where(
                        ServerMembershipDay.server_id == c.server_id
                    )
                )
                == 2
            )
        result = _run_migration(integration_database, "downgrade", "0012_server_metrics")
        assert result.returncode != 0 and "requires forward repair" in result.stderr
        async with runtime_engine.connect() as connection:
            assert all(
                (
                    await connection.exec_driver_sql(
                        health.SCHEMA_READINESS_QUERY, (health.EXPECTED_DATABASE_REVISION,)
                    )
                ).one()
            )
            assert await connection.scalar(
                text("SELECT has_table_privilege(current_user, 'server_membership_days', 'UPDATE')")
            )
            assert not await connection.scalar(
                text("SELECT has_table_privilege(current_user, 'server_metrics_state', 'UPDATE')")
            )
    finally:
        result = _run_migration(integration_database, "upgrade", "head")
        assert result.returncode == 0, result.stderr
        # The successful initial downgrade proved this table was empty. Upgrade
        # seeded baselines for older synthetic roots as well as this fixture;
        # retire those test-created aggregates after verifying refusal, so the
        # next validation can reset its disposable schema without erasing history.
        async with runtime_engine.begin() as connection:
            await connection.execute(delete(ServerMembershipDay))


async def test_readiness_rejects_incompatible_membership_schema(integration_database):
    engine = create_async_engine(integration_database.migration.url)
    try:
        async with engine.connect() as connection:
            transaction = await connection.begin()
            try:
                await connection.execute(
                    text(
                        "ALTER TABLE server_membership_days "
                        "DROP CONSTRAINT ck_server_membership_days_nonnegative"
                    )
                )
                assert not all(
                    (
                        await connection.exec_driver_sql(
                            health.SCHEMA_READINESS_QUERY, (health.EXPECTED_DATABASE_REVISION,)
                        )
                    ).one()
                )
            finally:
                await transaction.rollback()
    finally:
        await engine.dispose()


async def test_bootstrap_spanning_midnight_keeps_a_creation_day_baseline(
    integration_database, growth_community
):
    c = growth_community
    now = datetime.now(UTC)
    created = datetime.combine(now.date(), datetime.min.time(), UTC) - timedelta(seconds=1)
    engine = create_async_engine(integration_database.migration.url)
    try:
        async with engine.connect() as connection:
            transaction = await connection.begin()
            try:
                await connection.execute(
                    update(ServerMetricsState).values(
                        membership_started_at=created - timedelta(days=1)
                    )
                )
                await connection.execute(
                    update(Server).where(Server.id == c.server_id).values(created_at=created)
                )
                await connection.execute(
                    delete(ServerMembershipDay).where(ServerMembershipDay.server_id == c.server_id)
                )
                factory = async_sessionmaker(connection, join_transaction_mode="create_savepoint")
                async with factory() as session:
                    await stage_membership_count(session, c.server_id, created_at=created)
                    coverage, counts = await read_membership_days(
                        session, c.server_id, MetricPeriod(created.date(), now.date(), now)
                    )
                    assert coverage == created
                    assert counts == {created.date(): 1, now.date(): 1}
            finally:
                await transaction.rollback()
    finally:
        await engine.dispose()
