"""Reject schemas that cannot preserve the forbidden-word revision contract."""

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from app.core import health

pytestmark = pytest.mark.integration


@pytest.mark.parametrize(
    "schema_change",
    [
        "ALTER TABLE servers DROP CONSTRAINT ck_servers_forbidden_words_version",
        "ALTER TABLE servers ALTER COLUMN forbidden_words_version DROP DEFAULT",
        "ALTER TABLE servers ALTER COLUMN forbidden_words_version SET DEFAULT 2",
    ],
)
async def test_readiness_requires_forbidden_word_constraints(integration_database, schema_change):
    engine = create_async_engine(integration_database.migration.url)
    try:
        async with engine.connect() as connection:
            transaction = await connection.begin()
            try:
                result = await connection.exec_driver_sql(
                    health.SCHEMA_READINESS_QUERY, (health.EXPECTED_DATABASE_REVISION,)
                )
                assert all(result.one())
                await connection.execute(text(schema_change))
                result = await connection.exec_driver_sql(
                    health.SCHEMA_READINESS_QUERY, (health.EXPECTED_DATABASE_REVISION,)
                )
                assert not all(result.one())
            finally:
                await transaction.rollback()
    finally:
        await engine.dispose()
