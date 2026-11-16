"""The outbox processor wakes on a committed outbox insert instead of polling."""

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, Mock

from bson import Binary

from app.db.client import create_mongo_client
from app.db.outbox_wake import OutboxCommitListener
from app.integrations.rabbitmq import MemoryEventPublisher
from app.modules.messages.outbox import OutboxProcessor

SESSION = {"id": Binary(b"0123456789abcdef", 4)}


def started(request_id, name, **command):
    return SimpleNamespace(request_id=request_id, command_name=name, command=command)


def finished(request_id, name):
    return SimpleNamespace(request_id=request_id, command_name=name)


def transaction(number):
    return {"lsid": SESSION, "txnNumber": number, "autocommit": False}


def listener():
    wake = Mock()
    return OutboxCommitListener("message_outbox", wake), wake


def test_wakes_only_after_the_transaction_that_inserted_commits():
    observer, wake = listener()
    observer.started(started(1, "insert", insert="message_outbox", **transaction(7)))
    observer.succeeded(finished(1, "insert"))
    wake.assert_not_called()
    observer.started(started(2, "commitTransaction", commitTransaction=1, **transaction(7)))
    wake.assert_not_called()
    observer.succeeded(finished(2, "commitTransaction"))
    wake.assert_called_once_with()


def test_abort_other_collections_and_read_transactions_do_not_wake():
    observer, wake = listener()
    observer.started(started(1, "insert", insert="message_outbox", **transaction(1)))
    observer.started(started(2, "abortTransaction", abortTransaction=1, **transaction(1)))
    observer.succeeded(finished(2, "abortTransaction"))
    observer.started(started(3, "insert", insert="messages", **transaction(2)))
    observer.started(started(4, "commitTransaction", commitTransaction=1, **transaction(2)))
    observer.succeeded(finished(4, "commitTransaction"))
    # The aborted transaction's marker is gone: committing that number again is silent.
    observer.started(started(5, "commitTransaction", commitTransaction=1, **transaction(1)))
    observer.succeeded(finished(5, "commitTransaction"))
    wake.assert_not_called()


def test_failed_commit_keeps_the_marker_for_the_drivers_retry():
    observer, wake = listener()
    observer.started(started(1, "insert", insert="message_outbox", **transaction(3)))
    observer.started(started(2, "commitTransaction", commitTransaction=1, **transaction(3)))
    observer.failed(finished(2, "commitTransaction"))
    wake.assert_not_called()
    observer.started(started(3, "commitTransaction", commitTransaction=1, **transaction(3)))
    observer.succeeded(finished(3, "commitTransaction"))
    wake.assert_called_once_with()


def test_insert_outside_a_transaction_wakes_when_it_succeeds():
    observer, wake = listener()
    observer.started(started(1, "insert", insert="message_outbox", lsid=SESSION))
    observer.failed(finished(1, "insert"))
    wake.assert_not_called()
    observer.started(started(2, "insert", insert="message_outbox"))
    observer.succeeded(finished(2, "insert"))
    wake.assert_called_once_with()


def test_client_registers_the_listener_without_changing_other_options():
    observer, _ = listener()
    settings = SimpleNamespace(
        user="test-only",
        password=SimpleNamespace(get_secret_value=lambda: "test-only"),
        auth_source=None,
        name="discordia_test",
        direct_connection=True,
        tls=False,
        server_selection_timeout_seconds=1,
        connect_timeout_seconds=1,
        socket_timeout_seconds=1,
        max_pool_size=2,
        wait_queue_timeout_seconds=1,
        replica_set=None,
        host="127.0.0.1",
        port=27017,
    )
    client = create_mongo_client(settings, event_listeners=[observer])
    assert observer in client.options.event_listeners


def _processor(wake, interval=60.0):
    database = MagicMock()
    database.message_outbox.find_one_and_update = AsyncMock(return_value=None)
    processor = OutboxProcessor(
        database=database,
        publisher=MemoryEventPublisher(),
        poll_interval_seconds=interval,
        wake=wake,
    )
    return processor, database.message_outbox.find_one_and_update


async def test_processor_sleeps_until_the_commit_signal_then_claims_again():
    wake = asyncio.Event()
    processor, claim = _processor(wake)
    processor.start()
    await asyncio.sleep(0.05)
    assert claim.await_count == 1
    wake.set()
    await asyncio.sleep(0.05)
    assert claim.await_count == 2 and not wake.is_set()
    await processor.stop()


async def test_own_retry_bounds_the_sleep_and_the_sweep_still_runs_without_a_signal():
    wake = asyncio.Event()
    processor, claim = _processor(wake, interval=0.02)
    processor.start()
    await asyncio.sleep(0.1)
    assert claim.await_count >= 3
    await processor.stop()
    slow, _ = _processor(asyncio.Event())
    slow._retry_at = 0.0
    await asyncio.wait_for(slow._idle(), timeout=1)
