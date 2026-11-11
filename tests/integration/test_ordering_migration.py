"""Migration coverage for deterministic, lossless navigation-order backfill."""

import subprocess
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from sqlalchemy import delete, insert, select, text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.modules.community.models import (
    Category,
    Channel,
    Membership,
    ModerationAuditEntry,
    Role,
    Server,
    ServerFirstJoin,
    ServerMembershipDay,
)


@pytest.mark.integration
async def test_ordering_migration_preserves_rows_and_historical_group_order(
    integration_database,
    runtime_engine: AsyncEngine,
) -> None:
    """Backfill by creation order without materializing General or moving channels."""

    def migrate(*arguments: str) -> None:
        completed = subprocess.run(
            [sys.executable, "-m", "alembic", *arguments],
            cwd=Path(__file__).parents[2],
            env=integration_database.migration_environment(),
            capture_output=True,
            text=True,
            check=False,
            timeout=60,
        )
        assert completed.returncode == 0, completed.stderr

    migrate("downgrade", "0008_server_deletion")
    server_id, owner_id, membership_id, role_id = (uuid4() for _ in range(4))
    early_category_id, late_category_id = uuid4(), uuid4()
    general_early_id, general_late_id, categorized_id = uuid4(), uuid4(), uuid4()
    baseline = datetime(2026, 1, 1, tzinfo=UTC)
    try:
        async with runtime_engine.begin() as connection:
            await connection.execute(
                insert(Server).values(
                    id=server_id,
                    name="Legacy ordering",
                    created_by_user_id=owner_id,
                    creation_request_id=uuid4(),
                    owner_membership_id=membership_id,
                    default_role_id=role_id,
                )
            )
            await connection.execute(
                insert(Membership).values(
                    id=membership_id,
                    server_id=server_id,
                    user_id=owner_id,
                )
            )
            await connection.execute(
                insert(Role).values(
                    id=role_id,
                    server_id=server_id,
                    name="Member",
                    hierarchy_position=0,
                )
            )
            await connection.execute(
                insert(Category),
                [
                    {
                        "id": late_category_id,
                        "server_id": server_id,
                        "name": "Late",
                        "created_at": baseline + timedelta(seconds=2),
                    },
                    {
                        "id": early_category_id,
                        "server_id": server_id,
                        "name": "Early",
                        "created_at": baseline,
                    },
                ],
            )
            await connection.execute(
                insert(Channel),
                [
                    {
                        "id": general_late_id,
                        "server_id": server_id,
                        "category_id": None,
                        "name": "general-late",
                        "kind": "text",
                        "created_at": baseline + timedelta(seconds=3),
                    },
                    {
                        "id": categorized_id,
                        "server_id": server_id,
                        "category_id": early_category_id,
                        "name": "categorized",
                        "kind": "text",
                        "created_at": baseline + timedelta(seconds=1),
                    },
                    {
                        "id": general_early_id,
                        "server_id": server_id,
                        "category_id": None,
                        "name": "general-early",
                        "kind": "voice",
                        "created_at": baseline,
                    },
                ],
            )

        migrate("upgrade", "head")
        async with runtime_engine.connect() as connection:
            categories = (
                await connection.execute(
                    select(Category.id, Category.position)
                    .where(Category.server_id == server_id)
                    .order_by(Category.position)
                )
            ).all()
            general = (
                await connection.execute(
                    select(Channel.id, Channel.position)
                    .where(Channel.server_id == server_id, Channel.category_id.is_(None))
                    .order_by(Channel.position)
                )
            ).all()
            categorized = await connection.execute(
                select(Channel.category_id, Channel.position).where(Channel.id == categorized_id)
            )
            order_version = await connection.scalar(
                select(Server.order_version).where(Server.id == server_id)
            )

        assert categories == [(early_category_id, 0), (late_category_id, 1)]
        assert general == [(general_early_id, 0), (general_late_id, 1)]
        assert categorized.one() == (early_category_id, 0)
        assert order_version == 1

        # Upgrade seeded derived rows for legacy test roots; this case deliberately
        # tests ordering rollback, independently of newer history retention.
        async with runtime_engine.begin() as connection:
            await connection.execute(delete(ServerMembershipDay))
            await connection.execute(delete(ModerationAuditEntry))
        migrate("downgrade", "0008_server_deletion")
        async with runtime_engine.connect() as connection:
            retained_categories = await connection.scalar(
                text("SELECT count(*) FROM categories WHERE server_id = :server_id"),
                {"server_id": server_id},
            )
            retained_placements = (
                await connection.execute(
                    text(
                        "SELECT id, category_id FROM channels "
                        "WHERE server_id = :server_id ORDER BY id"
                    ),
                    {"server_id": server_id},
                )
            ).all()
        assert retained_categories == 2
        assert dict(retained_placements)[categorized_id] == early_category_id
    finally:
        migrate("upgrade", "head")
        async with runtime_engine.begin() as connection:
            await connection.execute(delete(Channel).where(Channel.server_id == server_id))
            await connection.execute(delete(Category).where(Category.server_id == server_id))
            await connection.execute(delete(Role).where(Role.server_id == server_id))
            await connection.execute(delete(Membership).where(Membership.server_id == server_id))
            await connection.execute(
                delete(ServerFirstJoin).where(ServerFirstJoin.server_id == server_id)
            )
            await connection.execute(
                delete(ServerMembershipDay).where(ServerMembershipDay.server_id == server_id)
            )
            await connection.execute(delete(Server).where(Server.id == server_id))
