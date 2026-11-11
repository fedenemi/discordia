"""Verify preference revisions and event intent on real PostgreSQL."""

import asyncio
from uuid import uuid4

import pytest
from sqlalchemy import delete, select

from app.modules.identity.models import IdentityOutbox, Profile
from tests.integration.test_profile_postgres import (
    _cleanup_user_and_profile,
    _profile_service,
    _seed_user_and_profile,
)


@pytest.mark.integration
async def test_changes_are_serialized_and_repetition_does_not_emit(runtime_engine):
    user_id = uuid4()
    await _seed_user_and_profile(runtime_engine, user_id)
    service = _profile_service(runtime_engine)
    try:

        async def edit(value):
            return await service.edit_my_profile(
                user_id, name=None, description=None, avatar_bytes=None, activity_preference=value
            )

        initial = await service.get_my_profile(user_id)
        assert initial.activity_preference == "automatic"
        assert initial.activity_preference_version == 1
        await asyncio.gather(edit("invisible"), edit("do_not_disturb"))
        result = await service.get_my_profile(user_id)
        assert result.activity_preference_version == 3
        assert result.description == "Initial description"
        await edit(result.activity_preference)
        async with runtime_engine.connect() as connection:
            rows = (
                await connection.execute(
                    select(IdentityOutbox).where(IdentityOutbox.user_id == user_id)
                )
            ).all()
            profile = (
                await connection.execute(
                    select(Profile.activity_preference, Profile.activity_preference_version).where(
                        Profile.user_id == user_id
                    )
                )
            ).one()
        assert len(rows) == 2
        assert profile.activity_preference_version == 3
        assert profile.activity_preference == result.activity_preference
    finally:
        async with runtime_engine.begin() as connection:
            await connection.execute(
                delete(IdentityOutbox).where(IdentityOutbox.user_id == user_id)
            )
        await _cleanup_user_and_profile(runtime_engine, user_id)


@pytest.mark.integration
async def test_broker_failure_retains_event_and_later_publishes(runtime_engine):
    import json

    import aio_pika
    from sqlalchemy import func, update

    from app.db.session import create_session_factory
    from app.integrations.rabbitmq import RabbitMqIdentityEventPublisher
    from app.modules.profile.publisher import (
        EVENT_TYPE,
        ActivityPreferencePublicationRepository,
        ActivityPreferencePublisherWorker,
    )
    from tests.integration.test_recovery_rabbitmq import rabbitmq_settings

    settings = rabbitmq_settings()
    connection = await aio_pika.connect(**settings.connection_parameters)
    channel = await connection.channel()
    exchange = await channel.declare_exchange(
        settings.events_exchange, aio_pika.ExchangeType.TOPIC, durable=True
    )
    user_id = uuid4()
    await _seed_user_and_profile(runtime_engine, user_id)
    service = _profile_service(runtime_engine)
    publisher = RabbitMqIdentityEventPublisher(settings.model_copy(update={"port": 1}))
    worker = ActivityPreferencePublisherWorker(
        repository=ActivityPreferencePublicationRepository(create_session_factory(runtime_engine)),
        event_publisher=publisher,
        batch_size=1,
        poll_interval_seconds=1,
    )
    try:
        await service.edit_my_profile(
            user_id, name=None, description=None, avatar_bytes=None, activity_preference="invisible"
        )
        assert await worker.run_once() == 1
        async with runtime_engine.begin() as database:
            row = (
                await database.execute(
                    select(
                        IdentityOutbox.id, IdentityOutbox.published_at, IdentityOutbox.attempt_count
                    ).where(IdentityOutbox.user_id == user_id)
                )
            ).one()
            assert row.published_at is None
            assert row.attempt_count == 1
            await database.execute(
                update(IdentityOutbox)
                .where(IdentityOutbox.id == row.id)
                .values(available_at=func.now())
            )
        queue = await channel.declare_queue(exclusive=True, auto_delete=True)
        await queue.bind(exchange, EVENT_TYPE)
        await publisher.close()
        publisher = RabbitMqIdentityEventPublisher(settings)
        worker = ActivityPreferencePublisherWorker(
            repository=ActivityPreferencePublicationRepository(
                create_session_factory(runtime_engine)
            ),
            event_publisher=publisher,
            batch_size=1,
            poll_interval_seconds=1,
        )
        assert await worker.run_once() == 1
        message = await queue.get(timeout=2)
        body = json.loads(message.body)
        assert body["id"] == str(row.id)
        assert body["payload"] == {
            "user_id": str(user_id),
            "activity_preference": "invisible",
            "activity_preference_version": "2",
        }
        await message.ack()
    finally:
        await publisher.close()
        await connection.close()
        async with runtime_engine.begin() as database:
            await database.execute(delete(IdentityOutbox).where(IdentityOutbox.user_id == user_id))
        await _cleanup_user_and_profile(runtime_engine, user_id)


@pytest.mark.integration
async def test_downgrade_refuses_to_discard_activity_history(integration_database, runtime_engine):
    import subprocess
    import sys
    from pathlib import Path

    user_id = uuid4()
    await _seed_user_and_profile(runtime_engine, user_id)
    try:
        await _profile_service(runtime_engine).edit_my_profile(
            user_id, name=None, description=None, avatar_bytes=None, activity_preference="invisible"
        )
        result = subprocess.run(
            [sys.executable, "-m", "alembic", "downgrade", "0007_custom_status"],
            cwd=Path(__file__).parents[2],
            env=integration_database.migration_environment(),
            capture_output=True,
            text=True,
            timeout=60,
        )
        assert result.returncode != 0
        assert "Cannot downgrade retained activity preferences or events" in result.stderr
        assert (
            await _profile_service(runtime_engine).get_my_profile(user_id)
        ).activity_preference == "invisible"
    finally:
        async with runtime_engine.begin() as connection:
            await connection.execute(
                delete(IdentityOutbox).where(IdentityOutbox.user_id == user_id)
            )
        await _cleanup_user_and_profile(runtime_engine, user_id)


@pytest.mark.integration
async def test_internal_snapshot_requires_credential_and_reads_database(
    integration_database, runtime_engine
):
    import httpx

    from app.core.config import InternalServiceSettings
    from app.core.factory import create_app
    from app.modules.profile.router import get_profile_service

    user_id = uuid4()
    await _seed_user_and_profile(runtime_engine, user_id)
    settings = integration_database.runtime.model_copy(deep=True)
    settings.internal_service = InternalServiceSettings(credential="integration-test-service")
    app = create_app(settings)
    app.dependency_overrides[get_profile_service] = lambda: _profile_service(runtime_engine)
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            body = {"user_ids": [str(user_id), str(uuid4())]}
            assert (
                await client.post("/internal/v1/activity-preferences", json=body)
            ).status_code == 401
            response = await client.post(
                "/internal/v1/activity-preferences",
                json=body,
                headers={"X-Service-Authorization": "integration-test-service"},
            )
            assert response.status_code == 200
            assert response.json() == [
                {
                    "user_id": str(user_id),
                    "activity_preference": "automatic",
                    "activity_preference_version": "1",
                }
            ]
    finally:
        await _cleanup_user_and_profile(runtime_engine, user_id)


@pytest.mark.integration
async def test_outbox_failure_rolls_back_preference(runtime_engine):
    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

    from app.modules.profile.repository import ProfileRepository

    class RejectOutboxSession(AsyncSession):
        def add(self, instance, *args, **kwargs):
            if isinstance(instance, IdentityOutbox):
                raise RuntimeError("simulated outbox failure")
            return super().add(instance, *args, **kwargs)

    user_id = uuid4()
    await _seed_user_and_profile(runtime_engine, user_id)
    repository = ProfileRepository(
        async_sessionmaker(runtime_engine, class_=RejectOutboxSession, expire_on_commit=False)
    )
    try:
        with pytest.raises(RuntimeError, match="simulated outbox failure"):
            await repository.update(
                user_id,
                display_name="New",
                bio=None,
                avatar_url=None,
                activity_preference="invisible",
            )
        result = await _profile_service(runtime_engine).get_my_profile(user_id)
        assert result.name == "Ada Lovelace"
        assert result.activity_preference == "automatic"
        assert result.activity_preference_version == 1
        async with runtime_engine.connect() as connection:
            assert (
                await connection.execute(
                    select(IdentityOutbox.id).where(IdentityOutbox.user_id == user_id)
                )
            ).first() is None
    finally:
        await _cleanup_user_and_profile(runtime_engine, user_id)


@pytest.mark.integration
async def test_database_rejects_unknown_preference(runtime_engine):
    from sqlalchemy import update
    from sqlalchemy.exc import IntegrityError

    user_id = uuid4()
    await _seed_user_and_profile(runtime_engine, user_id)
    try:
        with pytest.raises(IntegrityError):
            async with runtime_engine.begin() as connection:
                await connection.execute(
                    update(Profile)
                    .where(Profile.user_id == user_id)
                    .values(activity_preference="offline")
                )
        assert (
            await _profile_service(runtime_engine).get_my_profile(user_id)
        ).activity_preference == "automatic"
    finally:
        await _cleanup_user_and_profile(runtime_engine, user_id)
