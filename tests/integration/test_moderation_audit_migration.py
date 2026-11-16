"""Verify the additive moderation audit schema and safe retained-history backfill."""

import subprocess
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from sqlalchemy import delete, select, text, update
from sqlalchemy.exc import DBAPIError

from app.db.session import create_session_factory
from app.modules.community.models import (
    MemberMute,
    Membership,
    ModerationAuditEntry,
    ServerBan,
)
from app.modules.community.repository import create_server_atomically

pytestmark = pytest.mark.integration


def _migrate(database, *arguments: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-m", "alembic", *arguments],
        cwd=Path(__file__).parents[2],
        env=database.migration_environment(),
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )


async def test_migration_backfills_retained_mutes_and_bans_and_refuses_history_loss(
    integration_database,
    runtime_engine,
    fixture_community_cleanup,
) -> None:
    factory = create_session_factory(runtime_engine)
    owner_id, target_id, banned_user_id = uuid4(), uuid4(), uuid4()
    created_at = datetime(2026, 10, 31, 10, tzinfo=UTC)
    async with factory.begin() as session:
        created = await create_server_atomically(
            session,
            name="Moderation audit migration",
            icon_url=None,
            user_id=owner_id,
            request_id=uuid4(),
        )
        server = created.server
        fixture_community_cleanup.add(server.id)
        target = Membership(server_id=server.id, user_id=target_id)
        session.add(target)
        await session.flush([target])
        session.add(
            MemberMute(
                server_id=server.id,
                membership_id=target.id,
                created_by_user_id=owner_id,
                request_id=uuid4(),
                created_at=created_at,
                expires_at=created_at + timedelta(hours=2),
                revoked_at=created_at + timedelta(hours=1),
                revoked_by_user_id=owner_id,
            )
        )
        session.add(
            ServerBan(
                server_id=server.id,
                user_id=banned_user_id,
                created_by_user_id=owner_id,
                request_id=uuid4(),
                created_at=created_at + timedelta(minutes=1),
                revoked_at=created_at + timedelta(minutes=2),
                revoked_by_user_id=owner_id,
            )
        )

    # Rows are written at head because current models need every later column.
    # Removing only the audit branch then also undoes the revisions above the
    # merge, which keep these roots, mutes and bans in place.
    async with factory.begin() as session:
        await session.execute(delete(ModerationAuditEntry))
    downgraded = _migrate(
        integration_database, "downgrade", "0015_moderation_audit@0014_merge_channel_overrides"
    )
    assert downgraded.returncode == 0, downgraded.stderr

    upgraded = _migrate(integration_database, "upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stderr
    async with factory() as session:
        revision = await session.scalar(text("SELECT version_num FROM alembic_version"))
        entries = list(
            await session.scalars(
                select(ModerationAuditEntry)
                .where(ModerationAuditEntry.server_id == server.id)
                .order_by(ModerationAuditEntry.occurred_at, ModerationAuditEntry.id)
            )
        )
    assert revision == "0021_live_dispatch"
    assert [entry.action for entry in entries] == [
        "member_muted",
        "user_banned",
        "user_ban_revoked",
        "member_mute_revoked",
    ]
    assert {entry.target_user_id for entry in entries if entry.action.startswith("member_")} == {
        target_id
    }
    assert {entry.target_user_id for entry in entries if entry.action.startswith("user_")} == {
        banned_user_id
    }
    assert all(entry.source_event_id is None for entry in entries)

    with pytest.raises(DBAPIError):
        async with factory.begin() as session:
            await session.execute(
                update(ModerationAuditEntry)
                .where(ModerationAuditEntry.id == entries[0].id)
                .values(action="user_banned")
            )

    refused = _migrate(
        integration_database, "downgrade", "0015_moderation_audit@0014_merge_channel_overrides"
    )
    assert refused.returncode != 0
    assert "Moderation audit history requires forward repair" in refused.stderr
    async with factory() as session:
        assert await session.scalar(text("SELECT version_num FROM alembic_version")) == (
            "0021_live_dispatch"
        )
