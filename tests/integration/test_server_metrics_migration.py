"""Verify legacy membership seeds and refusal to erase post-rollout history."""

from datetime import UTC, datetime
from uuid import uuid4

import pytest
from sqlalchemy import delete, insert, select

from app.db.session import create_session_factory
from app.modules.community.models import (
    CommunityOutbox,
    ServerFirstJoin,
    ServerMembershipDay,
    ServerMetricsState,
)
from app.modules.community.repository import create_server_atomically
from app.modules.community.server_metrics_repository import stage_first_join
from tests.integration.test_add_reactions_migration import _run_migration

pytestmark = pytest.mark.integration


async def test_legacy_current_and_departed_members_seed_without_new_join_estimates(
    integration_database, runtime_engine, fixture_community_cleanup
):
    factory = create_session_factory(runtime_engine)
    owner, departed = uuid4(), uuid4()
    async with factory.begin() as session:
        created = await create_server_atomically(
            session, name="Legacy metric seeds", icon_url=None, user_id=owner, request_id=uuid4()
        )
        server = created.server.id
        fixture_community_cleanup.add(server)
        await session.execute(delete(ServerFirstJoin).where(ServerFirstJoin.server_id == server))
        await session.execute(
            delete(ServerMembershipDay).where(ServerMembershipDay.server_id == server)
        )
        await session.execute(
            insert(CommunityOutbox).values(
                id=uuid4(),
                server_id=server,
                access_version=1,
                event_type="servers.membership_changed.v1",
                payload={"user_id": str(departed), "present": False},
            )
        )
    try:
        result = _run_migration(integration_database, "downgrade", "0011_add_reactions")
        assert result.returncode == 0, result.stderr
        result = _run_migration(integration_database, "upgrade", "head")
        assert result.returncode == 0, result.stderr
        async with factory.begin() as session:
            rows = (
                await session.scalars(
                    select(ServerFirstJoin).where(ServerFirstJoin.server_id == server)
                )
            ).all()
            assert {row.user_id for row in rows} == {owner, departed}
            assert next(row for row in rows if row.user_id == departed).joined_at is None
            cutover = await session.scalar(select(ServerMetricsState.started_at))
            assert next(row for row in rows if row.user_id == owner).joined_at < cutover
            await stage_first_join(session, server, departed, datetime.now(UTC))
        async with factory() as session:
            assert (
                await session.scalar(
                    select(ServerFirstJoin.joined_at).where(
                        ServerFirstJoin.server_id == server, ServerFirstJoin.user_id == departed
                    )
                )
                is None
            )
    finally:
        result = _run_migration(integration_database, "upgrade", "head")
        assert result.returncode == 0, result.stderr


async def test_downgrade_refuses_tracked_first_joins_without_losing_the_schema(
    integration_database, runtime_engine, fixture_community_cleanup
):
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        created = await create_server_atomically(
            session, name="Tracked first join", icon_url=None, user_id=uuid4(), request_id=uuid4()
        )
        fixture_community_cleanup.add(created.server.id)
        # Reach the older first-join guard independently of the new snapshot guard.
        await session.execute(
            delete(ServerMembershipDay).where(ServerMembershipDay.server_id == created.server.id)
        )
    result = _run_migration(integration_database, "downgrade", "0011_add_reactions")
    assert result.returncode != 0
    assert "requires forward repair" in result.stderr
    async with factory() as session:
        assert (
            await session.scalar(
                select(ServerFirstJoin.user_id).where(
                    ServerFirstJoin.server_id == created.server.id
                )
            )
            is not None
        )
        assert await session.scalar(select(ServerMetricsState.started_at)) is not None
