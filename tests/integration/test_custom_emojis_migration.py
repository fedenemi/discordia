"""Verify the custom emoji migration round trip and its refusal to discard data."""

import subprocess
import sys
from pathlib import Path

import pytest
from sqlalchemy import delete, text

from app.db.session import create_session_factory
from app.modules.community.models import CustomEmoji, RolePermission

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


async def _state(runtime_engine) -> tuple[str, bool]:
    async with runtime_engine.connect() as connection:
        return (
            await connection.scalar(text("SELECT version_num FROM alembic_version")),
            await connection.scalar(text("SELECT to_regclass('public.custom_emojis') IS NOT NULL")),
        )


async def test_round_trip_without_emojis_or_grants(integration_database, runtime_engine) -> None:
    assert await _state(runtime_engine) == ("0020_merge_investigation_indexes", True)
    downgraded = _run_migration(integration_database, "downgrade", "0018_merge_moderation_audit")
    assert downgraded.returncode == 0, downgraded.stderr
    assert await _state(runtime_engine) == ("0018_merge_moderation_audit", False)
    upgraded = _run_migration(integration_database, "upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stderr
    assert await _state(runtime_engine) == ("0020_merge_investigation_indexes", True)


async def test_downgrade_refuses_retained_emojis_and_grants(
    integration_database, runtime_engine, invitation_community
) -> None:
    c = invitation_community
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        session.add(
            CustomEmoji(
                server_id=c.server_id,
                name="kept",
                image_url="https://images.example.test/kept.png",
                created_by=c.owner,
            )
        )
    refused = _run_migration(integration_database, "downgrade", "0018_merge_moderation_audit")
    assert refused.returncode != 0
    assert "Cannot downgrade after custom emojis have been uploaded" in refused.stderr
    assert await _state(runtime_engine) == ("0020_merge_investigation_indexes", True)

    async with factory.begin() as session:
        await session.execute(delete(CustomEmoji).where(CustomEmoji.server_id == c.server_id))
        session.add(RolePermission(role_id=c.default_role_id, permission="manage_emojis"))
    try:
        refused = _run_migration(integration_database, "downgrade", "0018_merge_moderation_audit")
        assert refused.returncode != 0
        assert "ck_role_permissions_permission" in refused.stderr
        assert await _state(runtime_engine) == ("0020_merge_investigation_indexes", True)
    finally:
        async with factory.begin() as session:
            await session.execute(
                delete(RolePermission).where(
                    RolePermission.role_id == c.default_role_id,
                    RolePermission.permission == "manage_emojis",
                )
            )
