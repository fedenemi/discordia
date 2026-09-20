import asyncio
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import delete, insert
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db.session import create_session_factory
from app.modules.identity.models import IdentityOutbox, User
from app.modules.identity.recovery.publisher import (
    RECOVERY_EXPIRED_ERROR,
    RECOVERY_PUBLISH_ERROR,
    RecoveryPublisherWorker,
)
from app.modules.identity.recovery.publisher_repository import (
    SqlAlchemyRecoveryPublicationRepository,
)
from app.modules.identity.recovery.service import RECOVERY_EVENT_TYPE


class RecordingPublisher:
    def __init__(self, failure: Exception | None = None) -> None:
        self.failure = failure
        self.events = []

    async def publish(self, event) -> None:
        self.events.append(event)
        if self.failure is not None:
            raise self.failure


class BlockingPublisher(RecordingPublisher):
    def __init__(self) -> None:
        super().__init__()
        self.started = asyncio.Event()
        self.release = asyncio.Event()

    async def publish(self, event) -> None:
        self.events.append(event)
        self.started.set()
        await self.release.wait()


def worker(engine: AsyncEngine, publisher) -> RecoveryPublisherWorker:
    return RecoveryPublisherWorker(
        repository=SqlAlchemyRecoveryPublicationRepository(create_session_factory(engine)),
        event_publisher=publisher,
        batch_size=10,
        poll_interval_seconds=1,
    )


async def create_pending_event(
    engine: AsyncEngine,
    *,
    expires_at: datetime,
    available_at: datetime,
) -> tuple[UUID, UUID]:
    user_id, event_id, reset_id = uuid4(), uuid4(), uuid4()
    created_at = datetime.now(UTC) - timedelta(seconds=1)
    async with engine.begin() as connection:
        await connection.execute(
            insert(User).values(
                id=user_id,
                email=f"{user_id}@example.com",
                password_hash="encoded-password-hash",
                status="active",
            )
        )
        await connection.execute(
            insert(IdentityOutbox).values(
                id=event_id,
                user_id=user_id,
                event_type=RECOVERY_EVENT_TYPE,
                payload={
                    "reset_id": str(reset_id),
                    "expires_at": expires_at.isoformat(),
                    "protected_envelope": {
                        "version": 1,
                        "nonce": "AQIDBAUGBwgJCgsM",
                    },
                },
                encrypted_payload=bytes(range(32)),
                encryption_key_id="recovery-key-v1",
                created_at=created_at,
                expires_at=expires_at,
                available_at=available_at,
            )
        )
    return user_id, event_id


async def cleanup(engine: AsyncEngine, user_id: UUID) -> None:
    async with engine.begin() as connection:
        await connection.execute(delete(IdentityOutbox).where(IdentityOutbox.user_id == user_id))
        await connection.execute(delete(User).where(User.id == user_id))


@pytest.mark.integration
async def test_confirmed_publication_is_terminal_and_erases_ciphertext(
    runtime_engine: AsyncEngine,
) -> None:
    now = datetime.now(UTC)
    user_id, event_id = await create_pending_event(
        runtime_engine,
        expires_at=now + timedelta(hours=1),
        available_at=now - timedelta(seconds=1),
    )
    publisher = RecordingPublisher()
    try:
        assert await worker(runtime_engine, publisher).run_once() == 1

        async with create_session_factory(runtime_engine)() as session:
            row = await session.get(IdentityOutbox, event_id)
        assert row is not None
        assert row.published_at is not None
        assert row.failed_at is None
        assert row.attempt_count == 1
        assert row.encrypted_payload is None
        assert row.encryption_key_id is None
        assert len(publisher.events) == 1
    finally:
        await cleanup(runtime_engine, user_id)


@pytest.mark.integration
async def test_broker_failure_retains_protected_work_for_a_later_retry(
    runtime_engine: AsyncEngine,
) -> None:
    now = datetime.now(UTC)
    user_id, event_id = await create_pending_event(
        runtime_engine,
        expires_at=now + timedelta(hours=1),
        available_at=now - timedelta(seconds=1),
    )
    publisher = RecordingPublisher(ConnectionError("broker unavailable"))
    try:
        assert await worker(runtime_engine, publisher).run_once() == 1

        async with create_session_factory(runtime_engine)() as session:
            row = await session.get(IdentityOutbox, event_id)
        assert row is not None
        assert row.published_at is None
        assert row.failed_at is None
        assert row.attempt_count == 1
        assert row.last_error_code == RECOVERY_PUBLISH_ERROR
        assert row.available_at > now
        assert row.encrypted_payload == bytes(range(32))
        assert row.encryption_key_id == "recovery-key-v1"
    finally:
        await cleanup(runtime_engine, user_id)


@pytest.mark.integration
async def test_expired_work_is_terminal_even_when_retry_time_is_in_the_future(
    runtime_engine: AsyncEngine,
) -> None:
    now = datetime.now(UTC)
    user_id, event_id = await create_pending_event(
        runtime_engine,
        expires_at=now - timedelta(seconds=1),
        available_at=now + timedelta(minutes=5),
    )
    publisher = RecordingPublisher()
    try:
        assert await worker(runtime_engine, publisher).run_once() == 1

        async with create_session_factory(runtime_engine)() as session:
            row = await session.get(IdentityOutbox, event_id)
        assert row is not None
        assert row.published_at is None
        assert row.failed_at is not None
        assert row.attempt_count == 0
        assert row.last_error_code == RECOVERY_EXPIRED_ERROR
        assert row.encrypted_payload is None
        assert row.encryption_key_id is None
        assert publisher.events == []
    finally:
        await cleanup(runtime_engine, user_id)


@pytest.mark.integration
async def test_concurrent_publishers_skip_an_already_locked_event(
    runtime_engine: AsyncEngine,
) -> None:
    now = datetime.now(UTC)
    user_id, event_id = await create_pending_event(
        runtime_engine,
        expires_at=now + timedelta(hours=1),
        available_at=now - timedelta(seconds=1),
    )
    publisher = BlockingPublisher()
    first = asyncio.create_task(worker(runtime_engine, publisher).run_once())
    try:
        await asyncio.wait_for(publisher.started.wait(), timeout=2)
        second_result = await worker(runtime_engine, RecordingPublisher()).run_once()
        publisher.release.set()

        assert second_result == 0
        assert await first == 1
        async with create_session_factory(runtime_engine)() as session:
            row = await session.get(IdentityOutbox, event_id)
        assert row is not None and row.attempt_count == 1
        assert len(publisher.events) == 1
    finally:
        publisher.release.set()
        await first
        await cleanup(runtime_engine, user_id)


@pytest.mark.integration
async def test_process_crash_rolls_back_attempt_for_stable_redelivery(
    runtime_engine: AsyncEngine,
) -> None:
    now = datetime.now(UTC)
    user_id, event_id = await create_pending_event(
        runtime_engine,
        expires_at=now + timedelta(hours=1),
        available_at=now - timedelta(seconds=1),
    )
    repository = SqlAlchemyRecoveryPublicationRepository(create_session_factory(runtime_engine))
    try:
        with pytest.raises(RuntimeError, match="simulated process failure"):
            async with repository.claim_next() as transaction:
                assert transaction is not None
                assert transaction.begin_attempt() == 1
                raise RuntimeError("simulated process failure")

        async with create_session_factory(runtime_engine)() as session:
            row = await session.get(IdentityOutbox, event_id)
        assert row is not None
        assert row.attempt_count == 0
        assert row.published_at is None
        assert row.failed_at is None
        assert row.encrypted_payload == bytes(range(32))
    finally:
        await cleanup(runtime_engine, user_id)
