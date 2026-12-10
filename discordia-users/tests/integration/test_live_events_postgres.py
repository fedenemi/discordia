"""Live cues commit with the change that causes them and leave no row once published."""

import asyncio
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.modules.identity.blocks.repository import SqlAlchemyUserBlockRepository
from app.modules.identity.models import IdentityOutbox, UserBlock
from app.modules.live.events import LIVE_DISPATCH_EVENT
from app.modules.live.publisher import LiveDispatchPublisherWorker, LivePublicationRepository
from app.modules.platform_status.models import PlatformIncident
from app.modules.platform_status.repository import SqlAlchemyIncidentRepository
from app.modules.platform_status.schemas import PublishIncident
from app.modules.profile.repository import ProfileRepository
from tests.integration.test_profile_postgres import (
    _cleanup_user_and_profile,
    _seed_user_and_profile,
)


async def _cues(factory, user_id) -> list[dict]:
    async with factory() as session:
        rows = await session.scalars(
            select(IdentityOutbox)
            .where(
                IdentityOutbox.user_id == user_id,
                IdentityOutbox.event_type == LIVE_DISPATCH_EVENT,
            )
            .order_by(IdentityOutbox.created_at, IdentityOutbox.id)
        )
        return [row.payload for row in rows]


@pytest.mark.integration
async def test_changes_write_one_cue_each_and_the_worker_removes_published_rows(
    runtime_engine, migration_engine
):
    user, other = uuid4(), uuid4()
    await _seed_user_and_profile(runtime_engine, user)
    await _seed_user_and_profile(runtime_engine, other)
    factory = async_sessionmaker(runtime_engine, expire_on_commit=False)
    incident = PublishIncident(
        id=uuid4(),
        title="Notice",
        description="Investigating",
        kind="maintenance",
        services=["users"],
    )

    async def publish():
        async with factory() as session:
            return await SqlAlchemyIncidentRepository(session).publish(user, incident)

    async def resolve():
        async with factory() as session:
            return await SqlAlchemyIncidentRepository(session).resolve(user, incident.id)

    try:
        profiles = ProfileRepository(factory)
        await profiles.update(user, display_name="Renamed", bio=None, avatar_url=None)
        # The preference has its own event and is not a public profile field.
        await profiles.update(
            user, display_name=None, bio=None, avatar_url=None, activity_preference="invisible"
        )
        async with factory() as session:
            blocks = SqlAlchemyUserBlockRepository(session)
            await blocks.add_block(user, other)
            await blocks.remove_block(user, other)
        # Retried publications and repeated resolutions announce the change once.
        await asyncio.gather(*(publish() for _ in range(4)))
        await asyncio.gather(resolve(), resolve())

        cues = await _cues(factory, user)
        assert [cue["event"] for cue in cues] == [
            "user.profile.updated",
            "user.blocks.changed",
            "user.blocks.changed",
            "platform.status.changed",
            "platform.status.changed",
        ]
        assert cues[0]["data"] == {"user_id": str(user)}
        assert cues[1]["audience"] == {"kind": "users", "user_ids": [str(user)]}
        assert await _cues(factory, other) == []

        publisher = AsyncMock()
        worker = LiveDispatchPublisherWorker(
            repository=LivePublicationRepository(factory),
            event_publisher=publisher,
            batch_size=50,
            poll_interval_seconds=30,
        )
        await worker.run_once()
        assert publisher.publish.await_count >= 5
        assert await _cues(factory, user) == []
    finally:
        async with runtime_engine.begin() as connection:
            await connection.execute(delete(UserBlock).where(UserBlock.blocker_user_id == user))
        async with migration_engine.begin() as connection:
            await connection.execute(
                delete(PlatformIncident).where(PlatformIncident.created_by == user)
            )
        await _cleanup_user_and_profile(runtime_engine, user)
        await _cleanup_user_and_profile(runtime_engine, other)
