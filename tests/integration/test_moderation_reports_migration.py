"""Verify moderation-report schema evolution and rollback guards in PostgreSQL."""

import subprocess
import sys
from pathlib import Path
from uuid import uuid4

import pytest
from sqlalchemy import insert, select, text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.modules.community.models import ModerationReport

pytestmark = pytest.mark.integration


def _run_migration(database, *arguments: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-m", "alembic", *arguments],
        cwd=Path(__file__).parents[2],
        env=database.migration_environment(),
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )


async def _schema_state(runtime_engine: AsyncEngine) -> tuple[str, bool, int, int]:
    async with runtime_engine.connect() as connection:
        return (
            await connection.execute(
                text(
                    "SELECT version_num, "
                    "to_regclass('public.moderation_reports') IS NOT NULL, "
                    "(SELECT count(*) FROM pg_index WHERE indexrelid IN ("
                    "to_regclass('public.uq_moderation_reports_pending_user'), "
                    "to_regclass('public.uq_moderation_reports_pending_message'), "
                    "to_regclass('public.ix_moderation_reports_server_status_created_at_id')"
                    ")), "
                    "(SELECT count(*) FROM pg_constraint "
                    "WHERE conrelid = to_regclass('public.moderation_reports') "
                    "AND conname IN ("
                    "'ck_moderation_reports_different_users', "
                    "'ck_moderation_reports_reason_normalized', "
                    "'ck_moderation_reports_target_shape', "
                    "'ck_moderation_reports_resolution_state', "
                    "'ck_moderation_reports_resolution_time')) "
                    "FROM alembic_version"
                )
            )
        ).one()


async def test_moderation_report_migration_round_trip(
    integration_database, runtime_engine: AsyncEngine
) -> None:
    assert await _schema_state(runtime_engine) == (
        "0020_merge_investigation_indexes",
        True,
        3,
        5,
    )

    downgraded = _run_migration(integration_database, "downgrade", "0014_merge_channel_overrides")
    assert downgraded.returncode == 0, downgraded.stderr
    assert await _schema_state(runtime_engine) == (
        "0014_merge_channel_overrides",
        False,
        0,
        0,
    )

    upgraded = _run_migration(integration_database, "upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stderr
    assert await _schema_state(runtime_engine) == (
        "0020_merge_investigation_indexes",
        True,
        3,
        5,
    )


async def test_moderation_report_runtime_role_has_only_required_table_access(
    runtime_engine: AsyncEngine,
) -> None:
    async with runtime_engine.connect() as connection:
        privileges = (
            await connection.execute(
                text(
                    "SELECT has_table_privilege(current_user, 'moderation_reports', 'SELECT'), "
                    "has_table_privilege(current_user, 'moderation_reports', 'INSERT'), "
                    "has_table_privilege(current_user, 'moderation_reports', 'UPDATE'), "
                    "has_table_privilege(current_user, 'moderation_reports', 'DELETE'), "
                    "has_table_privilege(current_user, 'moderation_reports', 'TRUNCATE')"
                )
            )
        ).one()
    assert privileges == (True, True, True, True, False)


async def test_moderation_report_downgrade_refuses_retained_rows(
    integration_database,
    runtime_engine: AsyncEngine,
    invitation_community,
) -> None:
    report_id = uuid4()
    async with runtime_engine.begin() as connection:
        await connection.execute(
            insert(ModerationReport).values(
                id=report_id,
                server_id=invitation_community.server_id,
                reporter_user_id=invitation_community.owner,
                request_id=uuid4(),
                target_type="user",
                target_user_id=invitation_community.peer,
                reason="Retained moderation evidence",
            )
        )

    result = _run_migration(integration_database, "downgrade", "0014_merge_channel_overrides")

    assert result.returncode != 0
    assert "Moderation reports require forward repair" in result.stderr
    async with runtime_engine.connect() as connection:
        assert (
            await connection.scalar(text("SELECT version_num FROM alembic_version"))
            == "0020_merge_investigation_indexes"
        )
        assert (
            await connection.scalar(
                select(ModerationReport.id).where(ModerationReport.id == report_id)
            )
            == report_id
        )
