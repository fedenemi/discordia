"""Exercise retry races, pagination, resolution and least-privilege storage on PostgreSQL."""

import asyncio
import subprocess
import sys
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from sqlalchemy import delete, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.modules.platform_status.models import PlatformIncident
from app.modules.platform_status.repository import SqlAlchemyIncidentRepository
from app.modules.platform_status.schemas import PublishIncident
from app.modules.platform_status.service import IncidentConflict
from tests.integration.test_profile_postgres import (
    _cleanup_user_and_profile,
    _seed_user_and_profile,
)


@pytest.mark.integration
async def test_platform_incident_lifecycle(runtime_engine, migration_engine, integration_database):
    actor, other = uuid4(), uuid4()
    await _seed_user_and_profile(runtime_engine, actor)
    await _seed_user_and_profile(runtime_engine, other)
    factory = async_sessionmaker(runtime_engine, expire_on_commit=False)
    commands = [
        PublishIncident(
            id=uuid4(),
            title=f"Notice {index}",
            description="Investigating",
            kind="degraded" if index else "maintenance",
            services=["users"],
        )
        for index in range(3)
    ]

    async def publish(command):
        async with factory() as session:
            return await SqlAlchemyIncidentRepository(session).publish(actor, command)

    async def resolve(incident_id, resolver=actor):
        async with factory() as session:
            return await SqlAlchemyIncidentRepository(session).resolve(resolver, incident_id)

    async def snapshot(cursor=None, limit=2):
        async with factory() as session:
            return await SqlAlchemyIncidentRepository(session).snapshot(cursor, limit)

    try:
        assert (await snapshot()).status == "operational"
        copies = await asyncio.gather(*(publish(commands[0]) for _ in range(5)))
        assert len({copy.created_at for copy in copies}) == 1
        assert (await snapshot()).status == "maintenance"
        rollback = subprocess.run(
            [sys.executable, "-m", "alembic", "downgrade", "0008_activity_preference"],
            cwd=Path(__file__).parents[2],
            env=integration_database.migration_environment(),
            capture_output=True,
            text=True,
            timeout=60,
        )
        assert rollback.returncode != 0
        assert "Retained platform incidents require forward repair" in rollback.stderr
        assert (await snapshot()).active_count == 1

        async with factory() as session:
            with pytest.raises(DBAPIError):
                await session.execute(
                    delete(PlatformIncident).where(PlatformIncident.id == commands[0].id)
                )
        async with migration_engine.connect() as connection:
            assert not (
                await connection.execute(
                    text("SELECT has_table_privilege(:role, 'platform_incidents', 'DELETE')"),
                    {"role": runtime_engine.url.username},
                )
            ).scalar()

        await asyncio.gather(*(publish(command) for command in commands[1:]))
        first = await snapshot()
        assert first.active_count == 3 and first.status == "degraded"
        assert len(first.incidents) == 2 and first.next_cursor == first.incidents[-1].id
        await resolve(first.next_cursor)
        second = await snapshot(first.next_cursor)
        assert second.active_count == 2 and len(second.incidents) == 1
        empty = await snapshot(UUID(int=(1 << 128) - 1))
        assert empty.active_count == 2 and empty.incidents == [] and empty.status == "degraded"
        with pytest.raises(IncidentConflict):
            await publish(commands[0].model_copy(update={"title": "Changed"}))
        async with factory() as session:
            with pytest.raises(IncidentConflict):
                await SqlAlchemyIncidentRepository(session).publish(other, commands[0])
        results = await asyncio.gather(resolve(commands[0].id), resolve(commands[0].id, other))
        assert results[0].resolved_at == results[1].resolved_at
        assert (await publish(commands[0])).resolved_at is not None
        for command in commands:
            await resolve(command.id)
        assert (await snapshot()).status == "operational"
        async with factory() as session:
            retained = (
                await session.scalars(
                    select(PlatformIncident).where(PlatformIncident.created_by == actor)
                )
            ).all()
            assert len(retained) == 3 and all(row.resolved_by for row in retained)
    finally:
        async with migration_engine.begin() as connection:
            await connection.execute(
                delete(PlatformIncident).where(PlatformIncident.created_by == actor)
            )
        await _cleanup_user_and_profile(runtime_engine, actor)
        await _cleanup_user_and_profile(runtime_engine, other)
