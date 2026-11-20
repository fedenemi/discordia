"""The community publisher wakes on a committed outbox row and keeps a safety sweep."""

import asyncio
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, patch

from pydantic import SecretStr

from app.core.config import DatabaseSettings
from app.db import outbox_wake
from app.db.outbox_wake import OutboxWake, OutboxWakeListener, wait_for_outbox_work
from app.modules.community.community_events import CommunityOutboxPublisherWorker


class Session:
    """Answer the claim query with no row and the next-due query with ``due``."""

    def __init__(self, counter, due=None) -> None:
        self.counter, self.due = counter, due

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_):
        return None

    def begin(self):
        return self

    async def scalar(self, statement):
        if "min(" in str(statement).lower():
            return self.due
        self.counter["claims"] += 1
        return None


async def test_wait_returns_on_wake_stop_or_timeout_and_clears_the_signal():
    stop, wake = asyncio.Event(), asyncio.Event()
    wake.set()
    await asyncio.wait_for(wait_for_outbox_work(stop, wake, 60), timeout=1)
    assert not wake.is_set()
    await asyncio.wait_for(wait_for_outbox_work(stop, None, 0.01), timeout=1)
    stop.set()
    await asyncio.wait_for(wait_for_outbox_work(stop, wake, None), timeout=1)


async def test_worker_sleeps_until_a_commit_wakes_it_instead_of_polling():
    counter, wake = {"claims": 0}, asyncio.Event()
    worker = CommunityOutboxPublisherWorker(lambda: Session(counter), AsyncMock(), 30, wake=wake)
    task = asyncio.create_task(worker.run())
    await asyncio.sleep(0.05)
    assert counter["claims"] == 1
    wake.set()
    await asyncio.sleep(0.05)
    assert counter["claims"] == 2
    worker.stop()
    await asyncio.wait_for(task, timeout=1)


async def test_idle_sleep_is_bounded_by_the_next_pending_row_and_never_spins():
    now = datetime.now(UTC)

    def worker(due):
        return CommunityOutboxPublisherWorker(lambda: Session({"claims": 0}, due), AsyncMock(), 30)

    assert await worker(None)._idle_timeout() == 30
    assert 4 < await worker(now + timedelta(seconds=5))._idle_timeout() <= 5
    assert await worker(now + timedelta(hours=1))._idle_timeout() == 30
    # Due now but not claimable (locked elsewhere): wait briefly rather than spin.
    assert await worker(now - timedelta(seconds=5))._idle_timeout() == 0.25


async def test_idle_falls_back_to_the_safety_sweep_when_the_database_fails():
    def failing():
        raise OSError("test-only database outage")

    assert await CommunityOutboxPublisherWorker(failing, AsyncMock(), 30)._idle_timeout() == 30


class FakeConnection:
    def __init__(self) -> None:
        self.callback = None
        self.terminated = None
        self.close = AsyncMock()

    def add_termination_listener(self, callback) -> None:
        self.terminated = callback

    async def add_listener(self, channel, callback) -> None:
        assert channel == "community_outbox"
        self.callback = callback


async def test_listener_wakes_on_connect_and_notification_and_reconnects_after_loss():
    wake = OutboxWake()
    event = wake.subscribe()
    first, second = FakeConnection(), FakeConnection()
    connect = AsyncMock(side_effect=[first, second])
    database = DatabaseSettings(
        host="test-only", port=5432, name="test_only", user="app", password=SecretStr("test-only")
    )
    listener = OutboxWakeListener(database, wake)
    with (
        patch.object(outbox_wake.asyncpg, "connect", connect),
        patch.object(outbox_wake, "_RECONNECT_DELAYS_SECONDS", (0.0,)),
    ):
        task = asyncio.create_task(listener.run())
        await asyncio.sleep(0.02)
        assert event.is_set()
        event.clear()
        first.callback(first, 1, "community_outbox", "")
        assert event.is_set()
        event.clear()
        first.terminated(first)
        await asyncio.sleep(0.05)
        assert connect.await_count == 2 and event.is_set()
        listener.stop()
        await asyncio.wait_for(task, timeout=1)
    first.close.assert_awaited_once()
    second.close.assert_awaited_once()
