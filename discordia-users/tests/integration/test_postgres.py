from __future__ import annotations

from typing import TYPE_CHECKING

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

if TYPE_CHECKING:
    from tests.conftest import IntegrationDatabase


@pytest.mark.integration
async def test_real_postgresql_connection(
    runtime_engine: AsyncEngine,
    integration_database: IntegrationDatabase,
) -> None:
    async with runtime_engine.connect() as connection:
        value = await connection.scalar(text("SELECT 1"))
        database_name = await connection.scalar(text("SELECT current_database()"))
        is_superuser = await connection.scalar(
            text("SELECT rolsuper FROM pg_roles WHERE rolname = current_user")
        )

    assert value == 1
    assert database_name == integration_database.runtime.database.name
    assert is_superuser is False
