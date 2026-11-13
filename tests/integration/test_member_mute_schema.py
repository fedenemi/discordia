"""Migration and database-constraint tests owned by temporary member mutes."""

import subprocess
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import TYPE_CHECKING
from uuid import uuid4

import pytest
from sqlalchemy import insert, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from app.modules.community.models import MemberMute, Membership, Role, Server

if TYPE_CHECKING:
    from tests.conftest import IntegrationDatabase

pytestmark = pytest.mark.integration


async def test_member_mutes_migration_round_trip(
    integration_database: "IntegrationDatabase",
    runtime_engine: AsyncEngine,
) -> None:
    """Revision 0007 owns both the mute table and its current-decision index."""

    async def migration_state() -> tuple[str, bool, bool]:
        async with runtime_engine.connect() as connection:
            row = await connection.execute(
                text(
                    "SELECT version_num, "
                    "to_regclass('public.member_mutes') IS NOT NULL AS table_present, "
                    "to_regclass('public.ix_member_mutes_server_membership_expires_at') "
                    "IS NOT NULL AS index_present "
                    "FROM alembic_version"
                )
            )
            return row.one()

    def run_migration(*arguments: str) -> None:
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

    assert await migration_state() == ("0020_merge_investigation_indexes", True, True)

    run_migration("downgrade", "0003_owner_membership_backfill")
    assert await migration_state() == ("0003_owner_membership_backfill", False, False)

    run_migration("upgrade", "head")
    assert await migration_state() == ("0020_merge_investigation_indexes", True, True)


async def test_member_mute_constraints_reject_impossible_lifecycle_rows(
    database_connection: AsyncConnection,
) -> None:
    server_id, owner_user_id = uuid4(), uuid4()
    owner_membership_id, default_role_id = uuid4(), uuid4()
    target_id, target_user_id = uuid4(), uuid4()
    await database_connection.execute(
        insert(Server).values(
            id=server_id,
            name=f"Mute constraints {uuid4()}",
            created_by_user_id=owner_user_id,
            creation_request_id=uuid4(),
            owner_membership_id=owner_membership_id,
            default_role_id=default_role_id,
        )
    )
    await database_connection.execute(
        insert(Membership),
        [
            {
                "id": owner_membership_id,
                "server_id": server_id,
                "user_id": owner_user_id,
            },
            {"id": target_id, "server_id": server_id, "user_id": target_user_id},
        ],
    )
    await database_connection.execute(
        insert(Role).values(
            id=default_role_id,
            server_id=server_id,
            name="Member",
            hierarchy_position=0,
        )
    )
    created_at = datetime.now(UTC)

    for values in (
        {"expires_at": created_at},
        {
            "expires_at": created_at + timedelta(minutes=1),
            "revoked_at": created_at,
            "revoked_by_user_id": None,
        },
    ):
        with pytest.raises(IntegrityError) as caught:
            async with database_connection.begin_nested():
                await database_connection.execute(
                    insert(MemberMute).values(
                        server_id=server_id,
                        membership_id=target_id,
                        created_by_user_id=owner_user_id,
                        request_id=uuid4(),
                        created_at=created_at,
                        **values,
                    )
                )
        assert caught.value.orig.sqlstate == "23514"
