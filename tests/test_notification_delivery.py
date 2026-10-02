"""T3 / AC4-6: receipt barriers, source revisions and bounded socket lifecycle."""

import asyncio
from uuid import UUID, uuid4

import pytest

from app.modules.realtime.notification_delivery import NotificationDelivery
from app.modules.realtime.notification_feed import NotificationFeed
from tests.unread_support import (
    MEMBERSHIP,
    OTHER_USER,
    SERVER,
    USER,
    Harness,
    LoopClock,
    Socket,
    changed,
    checkpoint,
    fixture_json,
    settle,
    wire,
)


@pytest.fixture
async def harness():
    value = Harness(NotificationFeed)
    await value.feed.start()
    try:
        yield value
    finally:
        await value.close()


@pytest.fixture
async def delivery():
    socket = Socket()
    scopes = {SERVER, *[uuid4() for _ in range(499)]}
    subscription = uuid4()
    lock = asyncio.Lock()
    value = NotificationDelivery(socket, subscription, scopes, write_lock=lock)
    await value.start()
    try:
        yield value, socket, scopes, lock
    finally:
        await value.close()


def receipt(subscription_id, sequence, **source):
    return {
        "type": "notification.ack.v1",
        "subscription_id": str(subscription_id),
        "delivery_seq": sequence,
        **source,
    }


async def test_duplicate_lower_revision_and_new_epoch_have_distinct_semantics(harness):
    socket = harness.socket()
    await harness.subscribe(socket)
    await harness.feed.handle_event(changed(revision="10"))
    assert (await socket.receive("invalidate"))["delivery_seq"] == "1"
    await harness.feed.handle_event(changed(revision="10"))
    await harness.feed.handle_event(changed(revision="9"))
    await settle()
    assert len(socket.of_type("invalidate")) == 1
    await harness.feed.handle_event(changed(revision="1", scope_epoch=uuid4()))
    assert (await socket.receive("invalidate"))["delivery_seq"] == "2"
    assert not socket.of_type("recovery_required")


async def test_gap_is_authorized_and_not_repeated_for_duplicate_or_lower_revisions(harness):
    socket = harness.socket()
    ready = await harness.subscribe(socket)
    await harness.feed.handle_event(changed(revision="10"))
    await socket.receive("invalidate")
    await harness.feed.handle_event(changed(revision="12"))
    recovery = await socket.receive("recovery_required")
    assert recovery["reason"] == "source_gap"
    assert recovery.get("server_ids") == [str(SERVER)] and "all" not in recovery
    assert "scope_revision" not in recovery and "scope_epoch" not in recovery
    await harness.feed.handle_control(
        socket, wire(receipt(ready["subscription_id"], recovery["delivery_seq"]))
    )
    await harness.feed.handle_event(changed(revision="12"))
    await harness.feed.handle_event(changed(revision="11"))
    await settle()
    assert len(socket.of_type("recovery_required")) == 1


async def test_revision_key_includes_change_channel_recipient_membership_and_epoch(harness):
    first, second = harness.socket(), harness.socket(OTHER_USER)
    await harness.subscribe(first)
    await harness.subscribe(second)
    events = [
        changed(revision="100"),
        changed(revision="1", channel_id=uuid4()),
        changed("channel-read", revision="1"),
        changed("channel-read", revision="1", recipient_user_id=OTHER_USER),
        changed("mark-all-batch", revision="1"),
    ]
    for event in events:
        await harness.feed.handle_event(event)
        await settle()
    assert len(first.of_type("invalidate")) == 4
    assert len(second.of_type("invalidate")) == 3
    assert not first.of_type("recovery_required") and not second.of_type("recovery_required")


async def test_first_large_source_revision_is_a_baseline_not_a_gap(harness):
    socket = harness.socket()
    await harness.subscribe(socket)
    await harness.feed.handle_event(fixture_json("valid/internal-channel-activity.json"))
    await socket.receive("invalidate")
    assert not socket.of_type("recovery_required")


async def test_partial_recipient_failure_retries_without_duplicating_completed_recipient(
    harness, monkeypatch
):
    first, second = harness.socket(), harness.socket()
    await harness.subscribe(first)
    await harness.subscribe(second)
    original = NotificationDelivery.invalidate
    blocked = True
    calls = 0

    async def fail_second(delivery, server_id):
        nonlocal calls
        calls += 1
        if calls == 2 and blocked:
            raise RuntimeError("local registration failed")
        await original(delivery, server_id)

    # Adapter registration is the delivery boundary; no production DI is added.
    monkeypatch.setattr(NotificationDelivery, "invalidate", fail_second)
    with pytest.raises(RuntimeError):
        await harness.feed.handle_event(changed())
    await settle()
    assert sum(len(s.of_type("invalidate")) for s in (first, second)) == 1
    blocked = False
    await harness.feed.handle_event(changed())
    await settle()
    await harness.feed.handle_event(changed())
    await settle()
    assert len(first.of_type("invalidate")) == len(second.of_type("invalidate")) == 1


async def test_false_checkpoint_interval_has_one_initial_and_one_final_recovery(harness):
    socket = harness.socket()
    ready = await harness.subscribe(socket)
    await harness.feed.handle_checkpoint(checkpoint(sequence="18", caught_up=False))
    initial = await socket.receive("recovery_required")
    assert initial.get("all") is True and initial["reason"] == "source_gap"
    await harness.feed.handle_control(
        socket, wire(receipt(ready["subscription_id"], initial["delivery_seq"]))
    )
    for sequence in ("19", "20"):
        await harness.feed.handle_checkpoint(checkpoint(sequence=sequence, caught_up=False))
    await settle()
    assert len(socket.of_type("recovery_required")) == 1
    await harness.feed.handle_checkpoint(checkpoint(sequence="21"))
    final = await socket.receive("recovery_required")
    assert final.get("all") is True and final["reason"] == "source_gap"
    assert int(final["delivery_seq"]) > int(initial["delivery_seq"])
    await harness.feed.handle_control(
        socket, wire(receipt(ready["subscription_id"], final["delivery_seq"]))
    )
    await harness.feed.handle_checkpoint(checkpoint(sequence="22"))
    await settle()
    assert len(socket.of_type("recovery_required")) == 2
    await harness.feed.handle_checkpoint(checkpoint(sequence="23", caught_up=False))
    assert (await socket.receive("recovery_required"))["reason"] == "source_gap"


async def test_final_checkpoint_before_initial_receipt_preserves_its_own_recovery_barrier(
    harness, monkeypatch
):
    """V270-T2 / I1 / AC4: catch-up cannot be downgraded to deferred invalidation."""
    clock = LoopClock(monkeypatch)
    socket = harness.socket()
    ready = await harness.subscribe(socket)
    await harness.feed.handle_checkpoint(checkpoint(sequence="18", caught_up=False))
    initial = await socket.receive("recovery_required")
    await settle()
    await harness.feed.handle_checkpoint(checkpoint(sequence="19"))
    await settle()
    assert len(socket.of_type("recovery_required")) == 1
    assert not socket.of_type("invalidate")

    await harness.feed.handle_control(
        socket, wire(receipt(ready["subscription_id"], initial["delivery_seq"]))
    )
    await settle()
    recoveries = socket.of_type("recovery_required")
    assert len(recoveries) == 2, "the caught-up checkpoint requires a distinct final barrier"
    final = recoveries[1]
    assert final["all"] is True and final["reason"] == "source_gap"
    assert int(final["delivery_seq"]) == int(initial["delivery_seq"]) + 1

    await harness.feed.handle_event(changed())
    await clock.advance(2.01)
    heartbeat = await socket.receive("heartbeat")
    assert heartbeat["heartbeat_seq"] == "19"
    assert heartbeat["delivery_seq"] == final["delivery_seq"]
    assert heartbeat["healthy"] is False
    assert not socket.of_type("invalidate"), "the final barrier needs its own receipt ACK"

    await harness.feed.handle_control(
        socket, wire(receipt(ready["subscription_id"], final["delivery_seq"]))
    )
    invalidation = await socket.receive("invalidate")
    assert int(invalidation["delivery_seq"]) == int(final["delivery_seq"]) + 1
    assert len(socket.of_type("recovery_required")) == 2
    assert not socket.closed


async def test_local_poison_registers_recovery_while_source_remains_healthy(harness):
    socket, other = harness.socket(), harness.socket(OTHER_USER)
    ready = await harness.subscribe(socket)
    await harness.subscribe(other)
    await harness.feed.handle_checkpoint(checkpoint())
    await harness.feed.recover(changed("channel-read"), reason="source_gap")
    recovery = await socket.receive("recovery_required")
    assert recovery.get("server_ids") == [str(SERVER)]
    assert not other.of_type("recovery_required")
    await harness.feed.handle_control(
        socket, wire(receipt(ready["subscription_id"], recovery["delivery_seq"]))
    )
    await harness.feed.handle_event(changed("channel-read"))
    await settle()
    assert not socket.of_type("invalidate"), "terminal recovery covers the poisoned revision"
    await harness.feed.handle_event(changed("channel-read", revision="2"))
    await socket.receive("invalidate")
    assert not socket.closed


async def test_rejoined_membership_is_a_distinct_revision_key(harness):
    socket = harness.socket()
    await harness.subscribe(socket)
    await harness.feed.handle_event(changed("channel-read", revision="100"))
    await socket.receive("invalidate")
    replacement = uuid4()
    harness.authority.memberships[(str(USER), str(SERVER))] = replacement
    await harness.feed.handle_event(
        changed("channel-read", revision="1", membership_id=replacement)
    )
    await socket.receive("invalidate")
    await harness.feed.handle_event(
        changed("channel-read", revision="101", membership_id=MEMBERSHIP)
    )
    await settle()
    assert len(socket.of_type("invalidate")) == 2
    assert not socket.of_type("recovery_required")


async def test_unattributable_poison_recovers_all_local_subscriptions(harness):
    sockets = [harness.socket(), harness.socket(OTHER_USER)]
    for socket in sockets:
        await harness.subscribe(socket)
    await harness.feed.recover(None, reason="source_gap")
    for socket in sockets:
        frame = await socket.receive("recovery_required")
        assert frame.get("all") is True and "server_ids" not in frame
        assert set(frame) == {"type", "subscription_id", "delivery_seq", "all", "reason"}


async def test_heartbeat_exposes_a_lost_single_control_without_incrementing_counter(
    delivery, monkeypatch
):
    value, socket, _, _ = delivery
    clock = LoopClock(monkeypatch)
    await value.checkpoint(checkpoint())
    await value.invalidate(SERVER)
    lost = await socket.receive("invalidate")
    await clock.advance(2.01)
    heartbeat = await socket.receive("heartbeat")
    assert heartbeat["delivery_seq"] == lost["delivery_seq"] == "1"
    assert heartbeat["heartbeat_seq"] == "18" and heartbeat["healthy"] is True
    await value.ack(
        receipt(
            heartbeat["subscription_id"],
            "0",
            publisher_epoch=heartbeat["publisher_epoch"],
            heartbeat_seq="18",
        )
    )
    await value.invalidate(SERVER)
    assert (await socket.receive("invalidate"))["delivery_seq"] == "2"


async def test_explicit_resync_after_lost_control_does_not_fabricate_receipt(harness):
    socket = harness.socket()
    ready = await harness.subscribe(socket)
    await harness.feed.handle_event(changed())
    lost = await socket.receive("invalidate")
    await harness.feed.handle_control(
        socket,
        wire(
            {
                "type": "notification.resync.v1",
                "subscription_id": ready["subscription_id"],
                "all": True,
            }
        ),
    )
    recovery = await socket.receive("recovery_required")
    assert int(recovery["delivery_seq"]) > int(lost["delivery_seq"])
    assert recovery.get("all") is True


async def test_no_checkpoint_is_fabricated_before_the_source_first_checkpoint(
    delivery, monkeypatch
):
    _, socket, _, _ = delivery
    clock = LoopClock(monkeypatch)
    await clock.advance(2.01)
    assert not socket.of_type("heartbeat")


async def test_source_staleness_has_one_recovery_and_unhealthy_heartbeats(delivery, monkeypatch):
    value, socket, _, _ = delivery
    clock = LoopClock(monkeypatch)
    await value.checkpoint(checkpoint())
    await clock.advance(2.01)
    assert (await socket.receive("heartbeat"))["healthy"] is True
    await clock.advance(2.01)
    recovery = await socket.receive("recovery_required")
    assert recovery["reason"] == "publisher_stale"
    assert (await socket.receive("heartbeat"))["healthy"] is False
    await value.ack(receipt(recovery["subscription_id"], recovery["delivery_seq"]))
    await clock.advance(2.01)
    assert len(socket.of_type("recovery_required")) == 1


async def test_idle_heartbeat_uses_zero_and_old_ack_is_idempotent(delivery, monkeypatch):
    value, socket, _, _ = delivery
    clock = LoopClock(monkeypatch)
    await value.checkpoint(checkpoint())
    await clock.advance(2.01)
    heartbeat = await socket.receive("heartbeat")
    assert heartbeat["delivery_seq"] == "0"
    ack = receipt(
        heartbeat["subscription_id"],
        "0",
        publisher_epoch=heartbeat["publisher_epoch"],
        heartbeat_seq="18",
    )
    await value.ack(ack)
    await value.ack(ack)
    await value.ack({**ack, "heartbeat_seq": "17"})
    assert not socket.closed


@pytest.mark.parametrize("field", ["delivery_seq", "heartbeat_seq"])
async def test_ack_ahead_of_issued_counters_is_rejected(delivery, field):
    value, _, _, _ = delivery
    source = checkpoint()
    await value.checkpoint(source)
    ack = receipt(
        uuid4(), "0", publisher_epoch=source["payload"]["publisher_epoch"], heartbeat_seq="18"
    )
    # Use the delivery's real subscription rather than an injectable UUID issuer.
    ack["subscription_id"] = str(value.subscription_id)
    ack[field] = "999"
    with pytest.raises(ValueError):
        await value.ack(ack)


async def test_overflow_reserves_recovery_and_receipt_ack_drains_deferred_changes(delivery):
    value, socket, scopes, _ = delivery
    socket.write_gate.clear()
    await value.invalidate(SERVER)
    await socket.write_started.wait()
    others = list(scopes - {SERVER})
    for scope in others[:65]:
        await value.invalidate(scope)
    socket.write_gate.set()
    recovery = await socket.receive("recovery_required")
    assert recovery["reason"] == "overflow" and recovery.get("all") is True
    before = len(socket.of_type("invalidate"))
    for scope in scopes:
        await value.invalidate(scope)
        await value.invalidate(scope)
    await settle()
    assert len(socket.of_type("invalidate")) == before
    # Receipt ACK resumes delivery while the test client's GET sweep is still pending.
    await value.ack(receipt(recovery["subscription_id"], recovery["delivery_seq"]))
    await settle()
    drained = socket.of_type("invalidate")[before:]
    assert drained or len(socket.of_type("recovery_required")) > 1
    assert all(UUID(frame["server_id"]) in scopes for frame in drained)
    assert not socket.closed


async def test_duplicate_scopes_coalesce_within_the_sixty_four_scope_queue(delivery):
    value, socket, _, _ = delivery
    socket.write_gate.clear()
    await value.invalidate(SERVER)
    await socket.write_started.wait()
    for _ in range(1000):
        await value.invalidate(SERVER)
    socket.write_gate.set()
    await settle()
    assert 1 <= len(socket.of_type("invalidate")) <= 2
    assert not socket.of_type("recovery_required")


async def test_scoped_recovery_union_over_one_hundred_promotes_to_all(delivery):
    value, socket, scopes, lock = delivery
    async with lock:
        for scope in list(scopes)[:101]:
            await value.recover({scope}, reason="source_gap")
    frame = await socket.receive("recovery_required")
    assert frame.get("all") is True and "server_ids" not in frame
    assert len(socket.of_type("recovery_required")) == 1


@pytest.mark.parametrize("kind", ["write", "receipt"])
async def test_four_second_write_or_recovery_receipt_deadline_closes_socket(
    delivery, monkeypatch, kind
):
    value, socket, _, _ = delivery
    clock = LoopClock(monkeypatch)
    if kind == "write":
        socket.write_gate.clear()
    await value.recover(None, reason="overflow")
    if kind == "receipt":
        await socket.receive("recovery_required")
        # send_json exposes the frame before the writer schedules the receipt
        # deadline. Let that task enter its sleep before advancing loop time.
        await settle()
    else:
        await socket.write_started.wait()
    await clock.advance(4.01)
    assert socket.closed == [1013]


async def test_heartbeat_and_ack_continue_while_recovery_waits_for_receipt(delivery, monkeypatch):
    value, socket, _, _ = delivery
    clock = LoopClock(monkeypatch)
    await value.checkpoint(checkpoint())
    await value.recover(None, reason="overflow")
    recovery = await socket.receive("recovery_required")
    await clock.advance(2.01)
    heartbeat = await socket.receive("heartbeat")
    assert heartbeat["healthy"] is False
    assert heartbeat["delivery_seq"] == recovery["delivery_seq"]
    await value.ack(receipt(recovery["subscription_id"], recovery["delivery_seq"]))
    assert not socket.closed


async def test_delivery_honors_shared_socket_write_lock(delivery):
    value, socket, _, lock = delivery
    async with lock:
        await value.invalidate(SERVER)
        await settle()
        assert not socket.of_type("invalidate")
        await socket.send_json({"type": "message_ack"})
    await socket.receive("invalidate")
    assert socket.frames[0]["type"] == "message_ack"


@pytest.mark.parametrize(
    "boundary", ["disconnect", "session", "membership", "shutdown", "queue-reset"]
)
async def test_cleanup_stops_notifications_and_preserves_other_sessions(
    harness, boundary, monkeypatch
):
    clock = LoopClock(monkeypatch)
    session = uuid4()
    first, second = harness.socket(session=session), harness.socket()
    await harness.subscribe(first)
    await harness.subscribe(second)
    await harness.feed.handle_checkpoint(checkpoint())
    if boundary == "disconnect":
        await harness.manager.disconnect(first)
    elif boundary == "session":
        await harness.manager.handle_session_revocation(USER, session)
    elif boundary == "membership":
        await harness.manager.handle_membership_revocation(USER)
    elif boundary == "shutdown":
        await harness.manager.close()
    else:
        await harness.feed.queue_reset()
    count = len(first.frames)
    await harness.feed.handle_event(changed())
    await clock.advance(2.01)
    assert len(first.frames) == count
    if boundary in {"disconnect", "session"}:
        assert not second.closed
        assert (await second.receive("invalidate"))["server_id"] == str(SERVER)
    if boundary in {"session", "membership", "queue-reset"}:
        assert first.closed


async def test_close_cancels_and_awaits_pending_socket_writer(delivery):
    value, socket, _, _ = delivery
    socket.write_gate.clear()
    await value.invalidate(SERVER)
    await socket.write_started.wait()
    await asyncio.wait_for(value.close(), timeout=1)
    assert socket.writing is False
    socket.write_gate.set()
    await settle()
    assert not socket.of_type("invalidate")
