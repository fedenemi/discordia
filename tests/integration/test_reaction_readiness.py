"""Inspect real catalogs so a revision stamp cannot hide an incompatible grant CHECK."""

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from app.core import health

pytestmark = pytest.mark.integration


@pytest.mark.parametrize("replacement", [None, "permission IS NOT NULL", "not_valid"])
async def test_readiness_rejects_missing_or_incompatible_permission_check(
    integration_database,
    replacement,
):
    engine = create_async_engine(integration_database.migration.url)
    try:
        async with engine.connect() as connection:
            transaction = await connection.begin()
            try:
                expression = await connection.scalar(
                    text(
                        "SELECT pg_get_expr(conbin, conrelid) FROM pg_constraint "
                        "WHERE conname = 'ck_role_permissions_permission' "
                        "AND conrelid = 'role_permissions'::regclass"
                    )
                )
                before = await connection.exec_driver_sql(
                    health.SCHEMA_READINESS_QUERY, (health.EXPECTED_DATABASE_REVISION,)
                )
                assert all(before.one())
                await connection.execute(
                    text(
                        "ALTER TABLE role_permissions "
                        "DROP CONSTRAINT ck_role_permissions_permission"
                    )
                )
                suffix = " NOT VALID" if replacement == "not_valid" else ""
                if replacement == "not_valid":
                    replacement = expression
                if replacement:
                    await connection.execute(
                        text(
                            "ALTER TABLE role_permissions ADD CONSTRAINT "
                            f"ck_role_permissions_permission CHECK ({replacement}){suffix}"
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
