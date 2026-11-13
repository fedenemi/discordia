"""Migration and rollback guards for terminal server deletion state."""

import subprocess
import sys
from pathlib import Path

import pytest
from sqlalchemy import text

pytestmark = pytest.mark.integration


def _run_migration(integration_database, *arguments: str):
    """Run Alembic with the isolated migration identity used by integration tests."""
    return subprocess.run(
        [sys.executable, "-m", "alembic", *arguments],
        cwd=Path(__file__).parents[2],
        env=integration_database.migration_environment(),
        capture_output=True,
        text=True,
        check=False,
        timeout=60,
    )


async def test_server_deletion_migration_round_trip(integration_database, runtime_engine) -> None:
    async def state():
        async with runtime_engine.connect() as connection:
            return (
                await connection.execute(
                    text(
                        "SELECT version_num, "
                        "to_regclass('public.server_deletions') IS NOT NULL, "
                        "EXISTS (SELECT 1 FROM information_schema.columns "
                        "WHERE table_schema = 'public' AND table_name = 'servers' "
                        "AND column_name = 'deleted_at') FROM alembic_version"
                    )
                )
            ).one()

    assert await state() == ("0020_merge_investigation_indexes", True, True)
    downgraded = _run_migration(integration_database, "downgrade", "0007_member_mutes")
    assert downgraded.returncode == 0, downgraded.stderr
    assert await state() == ("0007_member_mutes", False, False)
    upgraded = _run_migration(integration_database, "upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stderr
    assert await state() == ("0020_merge_investigation_indexes", True, True)
