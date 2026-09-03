import os
from pathlib import Path

import pytest
from sqlalchemy import text

from app.core.config import Settings
from app.db.session import create_database_engine


@pytest.mark.integration
async def test_real_postgresql_connection() -> None:
    if os.getenv("RUN_POSTGRES_INTEGRATION_TESTS") != "1":
        pytest.skip("set RUN_POSTGRES_INTEGRATION_TESTS=1 to use the isolated test database")

    env_file = Path(os.getenv("TEST_DATABASE_ENV_FILE", "../discordia-infra/.env.test"))
    if env_file.is_file():
        settings = Settings(_env_file=env_file, _env_prefix="SERVERS_")
    else:
        settings = Settings(_env_file=None)

    if not settings.database.name.endswith("_test"):
        pytest.fail("integration tests require a database whose name ends in _test")

    engine = create_database_engine(settings)

    try:
        async with engine.connect() as connection:
            value = await connection.scalar(text("SELECT 1"))
            database_name = await connection.scalar(text("SELECT current_database()"))
            is_superuser = await connection.scalar(
                text("SELECT rolsuper FROM pg_roles WHERE rolname = current_user")
            )
    finally:
        await engine.dispose()

    assert value == 1
    assert database_name == settings.database.name
    assert is_superuser is False
