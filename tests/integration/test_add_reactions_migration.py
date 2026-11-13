"""Verify the reaction vocabulary and rollback against real PostgreSQL."""

import subprocess
import sys
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, insert, select, text
from sqlalchemy.exc import IntegrityError

from app.core.factory import create_app
from app.db.session import create_session_factory
from app.modules.community.models import RolePermission, ServerFirstJoin, ServerMembershipDay
from app.modules.community.repository import create_server_atomically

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


async def _create_role(runtime_engine, cleanup):
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        created = await create_server_atomically(
            session,
            name="Reaction migration",
            icon_url=None,
            user_id=uuid4(),
            request_id=uuid4(),
        )
        # This fixture exercises an earlier migration with no retained metric writes.
        await session.execute(
            delete(ServerFirstJoin).where(ServerFirstJoin.server_id == created.server.id)
        )
        await session.execute(
            delete(ServerMembershipDay).where(ServerMembershipDay.server_id == created.server.id)
        )
        cleanup.add(created.server.id)
        return created.server.default_role_id


async def test_reaction_migration_preserves_grants_and_validates_vocabulary(
    integration_database, runtime_engine, fixture_community_cleanup
) -> None:
    role_id = await _create_role(runtime_engine, fixture_community_cleanup)
    async with runtime_engine.connect() as connection:
        previous = set(
            await connection.scalars(
                select(RolePermission.permission).where(RolePermission.role_id == role_id)
            )
        )
    assert "add_reactions" not in previous

    try:
        downgraded = _run_migration(integration_database, "downgrade", "0010_server_settings")
        assert downgraded.returncode == 0, downgraded.stderr
        async with runtime_engine.begin() as connection:
            with pytest.raises(IntegrityError):
                async with connection.begin_nested():
                    await connection.execute(
                        insert(RolePermission).values(role_id=role_id, permission="add_reactions")
                    )
        with TestClient(create_app(integration_database.runtime)) as client:
            assert client.get("/readyz").status_code == 503

        upgraded = _run_migration(integration_database, "upgrade", "head")
        assert upgraded.returncode == 0, upgraded.stderr
        async with runtime_engine.begin() as connection:
            current = set(
                await connection.scalars(
                    select(RolePermission.permission).where(RolePermission.role_id == role_id)
                )
            )
            assert current == previous
            await connection.execute(
                insert(RolePermission).values(role_id=role_id, permission="add_reactions")
            )
            with pytest.raises(IntegrityError):
                async with connection.begin_nested():
                    await connection.execute(
                        insert(RolePermission).values(
                            role_id=role_id, permission="unknown_permission"
                        )
                    )
        with TestClient(create_app(integration_database.runtime)) as client:
            assert client.get("/readyz").status_code == 200
    finally:
        async with runtime_engine.begin() as connection:
            await connection.execute(
                delete(RolePermission).where(
                    RolePermission.role_id == role_id,
                    RolePermission.permission == "add_reactions",
                )
            )
        restored = _run_migration(integration_database, "upgrade", "head")
        assert restored.returncode == 0, restored.stderr


async def test_reaction_downgrade_with_grants_rolls_back_without_data_loss(
    integration_database, runtime_engine, fixture_community_cleanup
) -> None:
    role_id = await _create_role(runtime_engine, fixture_community_cleanup)
    async with runtime_engine.begin() as connection:
        await connection.execute(
            insert(RolePermission).values(role_id=role_id, permission="add_reactions")
        )
    try:
        downgraded = _run_migration(integration_database, "downgrade", "0010_server_settings")
        assert downgraded.returncode != 0
        assert "ck_role_permissions_permission" in downgraded.stderr
        async with runtime_engine.begin() as connection:
            revision = await connection.scalar(text("SELECT version_num FROM alembic_version"))
            assert revision == "0020_merge_investigation_indexes"
            assert (
                await connection.scalar(
                    select(RolePermission.permission).where(
                        RolePermission.role_id == role_id,
                        RolePermission.permission == "add_reactions",
                    )
                )
                == "add_reactions"
            )
            with pytest.raises(IntegrityError):
                async with connection.begin_nested():
                    await connection.execute(
                        insert(RolePermission).values(
                            role_id=role_id, permission="unknown_permission"
                        )
                    )
        with TestClient(create_app(integration_database.runtime)) as client:
            assert client.get("/readyz").status_code == 200
    finally:
        async with runtime_engine.begin() as connection:
            await connection.execute(
                delete(RolePermission).where(
                    RolePermission.role_id == role_id,
                    RolePermission.permission == "add_reactions",
                )
            )
