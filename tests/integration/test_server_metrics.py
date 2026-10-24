"""Prove first-join persistence with real PostgreSQL constraints and runtime grants."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core import health
from app.modules.community.models import ServerFirstJoin
from app.modules.community.server_metrics_repository import stage_first_join
from tests.integration.test_community_schema import _create_community

pytestmark = pytest.mark.integration


async def test_first_join_is_immutable_across_rejoin_and_failed_transactions(database_connection):
    ids = await _create_community(database_connection)
    user = uuid4()
    first = datetime.now(UTC) - timedelta(days=2)
    factory = async_sessionmaker(
        database_connection, expire_on_commit=False, join_transaction_mode="create_savepoint"
    )
    async with factory() as session:
        await stage_first_join(session, ids.server_id, user, first)
        await session.commit()
        await stage_first_join(session, ids.server_id, user, datetime.now(UTC))
        await session.commit()
        rows = (
            await session.scalars(
                select(ServerFirstJoin).where(ServerFirstJoin.server_id == ids.server_id)
            )
        ).all()
        assert len(rows) == 1
        assert rows[0].joined_at == first
        await session.rollback()
        other = uuid4()
        await stage_first_join(session, ids.server_id, other, datetime.now(UTC))
        await session.rollback()
        assert (
            await session.scalar(
                select(ServerFirstJoin.user_id).where(ServerFirstJoin.user_id == other)
            )
            is None
        )


@pytest.mark.parametrize(
    "definition", [None, "(joined_at, server_id)", "(server_id, joined_at) WHERE false"]
)
async def test_metric_readiness_rejects_missing_or_incompatible_date_index(
    integration_database, definition
):
    engine = create_async_engine(integration_database.migration.url)
    try:
        async with engine.connect() as connection:
            transaction = await connection.begin()
            try:
                before = await connection.exec_driver_sql(
                    health.SCHEMA_READINESS_QUERY, (health.EXPECTED_DATABASE_REVISION,)
                )
                assert all(before.one())
                await connection.execute(text("DROP INDEX ix_server_first_joins_server_joined"))
                if definition:
                    await connection.execute(
                        text(
                            "CREATE INDEX ix_server_first_joins_server_joined "
                            "ON server_first_joins " + definition
                        )
                    )
                result = await connection.exec_driver_sql(
                    health.SCHEMA_READINESS_QUERY, (health.EXPECTED_DATABASE_REVISION,)
                )
                assert not all(result.one())
            finally:
                await transaction.rollback()
    finally:
        await engine.dispose()


async def test_runtime_cannot_rewrite_first_joins_or_metric_coverage(runtime_engine):
    async with runtime_engine.connect() as connection:
        privileges = {
            table: {
                action: await connection.scalar(
                    text("SELECT has_table_privilege(current_user, :table, :action)"),
                    {"table": table, "action": action},
                )
                for action in ("SELECT", "INSERT", "UPDATE", "DELETE")
            }
            for table in ("server_first_joins", "server_metrics_state")
        }
    assert privileges["server_first_joins"] == {
        "SELECT": True,
        "INSERT": True,
        "UPDATE": False,
        "DELETE": True,
    }
    assert privileges["server_metrics_state"] == {
        "SELECT": True,
        "INSERT": False,
        "UPDATE": False,
        "DELETE": False,
    }
