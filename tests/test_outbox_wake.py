"""Publishers wake on a committed outbox row and never depend on the signal alone."""

import asyncio
from contextlib import asynccontextmanager
from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch
from uuid import uuid4

from pydantic import SecretStr

from app.core.config import DatabaseSettings
from app.db import outbox_wake
from app.db.outbox_wake import OutboxWake, OutboxWakeListener, wait_for_outbox_work
from app.modules.identity.recovery.publisher import RecoveryPublisherWorker
from app.modules.identity.sessions.publisher import SessionRevocationPublisherWorker


class EmptyRepository:
    """Count claim attempts against a durable queue that has no due row."""

    def __init__(self) -> None:
        self.claims = 0

    @asynccontextmanager
    async def claim_next(self):
        self.claims += 1
        yield None


async def _settle() -> None:
    for _ in range(5):
        await asyncio.sleep(0)


def test_one_notification_wakes_every_subscribed_publisher():
    wake = OutboxWake()
    first, second = wake.subscribe(), wake.subscribe()
    wake.notify()
    assert first.is_set() and second.is_set()


async def test_wait_returns_on_wake_stop_or_timeout_and_clears_the_signal():
    stop, wake = asyncio.Event(), asyncio.Event()
    wake.set()
    await asyncio.wait_for(wait_for_outbox_work(stop, wake, 60), timeout=1)
    assert not wake.is_set()
    await asyncio.wait_for(wait_for_outbox_work(stop, wake, 0.01), timeout=1)
    await asyncio.wait_for(wait_for_outbox_work(stop, None, 0.01), timeout=1)
    stop.set()
    await asyncio.wait_for(wait_for_outbox_work(stop, wake, None), timeout=1)


async def _assert_wakes_without_polling(worker_type) -> None:
    repository, wake = EmptyRepository(), asyncio.Event()
    worker = worker_type(
        repository=repository,
        event_publisher=AsyncMock(),
        batch_size=10,
        poll_interval_seconds=60,
        wake=wake,
    )
    task = asyncio.create_task(worker.run())
    await _settle()
    assert repository.claims == 1
    await asyncio.sleep(0.05)
    assert repository.claims == 1
    wake.set()
    await _settle()
    assert repository.claims == 2
    worker.stop()
    await asyncio.wait_for(task, timeout=1)


async def test_session_revocation_worker_sleeps_until_a_commit_wakes_it():
    await _assert_wakes_without_polling(SessionRevocationPublisherWorker)


async def test_recovery_worker_sleeps_until_a_commit_wakes_it():
    await _assert_wakes_without_polling(RecoveryPublisherWorker)


async def test_a_retry_the_worker_scheduled_bounds_its_sleep_below_the_safety_sweep():
    worker = SessionRevocationPublisherWorker(
        repository=EmptyRepository(),
        event_publisher=AsyncMock(),
        batch_size=10,
        poll_interval_seconds=60,
    )
    assert worker._idle_timeout() == 60
    worker._remember_retry(timedelta(seconds=30))
    worker._remember_retry(timedelta(seconds=2))
    worker._remember_retry(timedelta(seconds=10))
    assert 0 < worker._idle_timeout() <= 2


async def test_rescheduled_recovery_publication_is_remembered_for_the_next_sleep():
    transaction = SimpleNamespace(
        publication=SimpleNamespace(event_id=uuid4(), expires_at=None, claimed_at=None),
        begin_attempt=Mock(return_value=1),
        mark_published=AsyncMock(),
        reschedule=AsyncMock(),
        mark_failed=AsyncMock(),
    )
    publisher = AsyncMock()
    publisher.publish.side_effect = RuntimeError("test-only broker failure")
    worker = RecoveryPublisherWorker(
        repository=EmptyRepository(),
        event_publisher=publisher,
        batch_size=1,
        poll_interval_seconds=60,
    )
    serializer = "app.modules.identity.recovery.publisher.serialize_recovery_event"
    with patch(serializer, return_value=Mock()):
        await worker._process(transaction)
    transaction.reschedule.assert_awaited_once()
    assert worker._retry_at is not None


class FakeConnection:
    def __init__(self) -> None:
        self.callback = None
        self.terminated = None
        self.close = AsyncMock()

    def add_termination_listener(self, callback) -> None:
        self.terminated = callback

    async def add_listener(self, channel, callback) -> None:
        assert channel == "identity_outbox"
        self.callback = callback


def _database() -> DatabaseSettings:
    return DatabaseSettings(
        host="test-only", port=5432, name="test_only", user="app", password=SecretStr("test-only")
    )


async def test_listener_wakes_on_connect_and_on_each_notification_then_reconnects():
    wake = OutboxWake()
    event = wake.subscribe()
    first, second = FakeConnection(), FakeConnection()
    connect = AsyncMock(side_effect=[first, second])
    listener = OutboxWakeListener(_database(), wake)
    with (
        patch.object(outbox_wake.asyncpg, "connect", connect),
        patch.object(outbox_wake, "_RECONNECT_DELAYS_SECONDS", (0.0,)),
    ):
        task = asyncio.create_task(listener.run())
        await _settle()
        # A connection that just started may have missed earlier commits.
        assert event.is_set()
        event.clear()
        first.callback(first, 1, "identity_outbox", "")
        assert event.is_set()
        event.clear()
        first.terminated(first)
        await asyncio.sleep(0.05)
        assert connect.await_count == 2 and event.is_set()
        first.close.assert_awaited_once()
        listener.stop()
        await asyncio.wait_for(task, timeout=1)
    second.close.assert_awaited_once()
    assert connect.await_args.kwargs["password"] == "test-only"


async def test_listener_keeps_retrying_when_the_database_is_unreachable():
    listener = OutboxWakeListener(_database(), OutboxWake())
    connect = AsyncMock(side_effect=OSError("test-only refusal"))
    with (
        patch.object(outbox_wake.asyncpg, "connect", connect),
        patch.object(outbox_wake, "_RECONNECT_DELAYS_SECONDS", (0.0,)),
    ):
        task = asyncio.create_task(listener.run())
        await asyncio.sleep(0.05)
        assert connect.await_count >= 2 and not task.done()
        listener.stop()
        await asyncio.wait_for(task, timeout=1)
