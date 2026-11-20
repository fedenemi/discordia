"""Verify private-call reservations, conditional transitions and real MongoDB leases."""

import asyncio
import os
from copy import deepcopy
from datetime import timedelta
from uuid import uuid4

import pytest
from pymongo.errors import OperationFailure

from app.core.health import _call_index_readiness_problem
from app.db.migrations.runner import run_migrations
from app.modules.calls.repository import CallRepository
from app.modules.calls.service import CallError
from tests.test_private_calls import action, actor, policy, start_command

pytest_plugins = ["tests.integration.test_mongodb"]
pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        os.getenv("RUN_MONGODB_INTEGRATION_TESTS") != "1", reason="requires isolated MongoDB"
    ),
]


@pytest.fixture
async def call_world(runtime_database, migration_database):
    _, database = runtime_database
    _, migration = migration_database
    await run_migrations(migration)
    world = policy(CallRepository(database))
    world.database, world.migration = database, migration
    yield world
    await migration.private_calls.delete_many(
        {"participants": {"$in": [world.alice.user, world.bob.user]}}
    )
    await migration.message_outbox.delete_many({"payload.caller_id": world.alice.user})


async def ring_events(world, call):
    """Read the staged ringing facts of one call in insertion order."""
    rows = (
        await world.database.message_outbox.find({"payload.call_id": call.id})
        .sort("created_at", 1)
        .to_list(length=10)
    )
    return [(row["event_type"].split(".")[1], row["payload"].get("outcome")) for row in rows]


async def test_concurrent_attempts_reserve_both_users_and_release_on_end(call_world):
    w = call_world
    attempts = await asyncio.gather(
        *(w.service.start(w.alice, start_command(w.pair.id)) for _ in range(4)),
        return_exceptions=True,
    )
    winners = [result for result in attempts if not isinstance(result, Exception)]
    assert len(winners) == 1
    assert all(
        isinstance(result, CallError) and result.code == "busy"
        for result in attempts
        if isinstance(result, Exception)
    )
    call = winners[0]
    assert (await w.service.store.active(w.bob.user)).id == call.id
    await w.service.act(w.bob, action("reject", call.id))
    next_call = await w.service.start(w.alice, start_command(w.pair.id))
    assert next_call.id != call.id
    assert await _call_index_readiness_problem(w.database) is None


async def test_start_replay_is_durable_and_cannot_switch_conversation(call_world):
    w = call_world
    command = start_command(w.pair.id)
    first, second = await asyncio.gather(
        w.service.start(w.alice, command), w.service.start(w.alice, command)
    )
    assert first.id == second.id
    await w.service.act(w.alice, action("end", first.id))
    assert (await w.service.start(actor(w.alice.user), command)).state == "ended"
    with pytest.raises(CallError, match="conflict"):
        await w.service.start(w.alice, start_command(uuid4(), command.request_id))
    assert await w.database.private_calls.count_documents({"caller_id": w.alice.user}) == 1


async def test_two_repositories_race_acceptance_and_caller_hang_up(call_world):
    w = call_world
    from app.modules.calls.service import PrivateCalls

    remote = PrivateCalls(CallRepository(w.database), w.direct, clock=w.clock)
    call = await w.service.start(w.alice, start_command(w.pair.id))
    sibling = actor(w.bob.user)
    answers = await asyncio.gather(
        w.service.act(w.bob, action("accept", call.id)),
        remote.act(sibling, action("accept", call.id)),
        return_exceptions=True,
    )
    assert sum(isinstance(result, CallError) for result in answers) == 1
    assert (await remote.current(w.bob.user, call.id)).revision == 1
    await w.service.act(w.alice, action("end", call.id))
    new = await w.service.start(w.alice, start_command(w.pair.id))
    await asyncio.gather(
        remote.act(w.bob, action("accept", new.id)), w.service.act(w.alice, action("end", new.id))
    )
    assert (await remote.current(w.bob.user, new.id)).state == "ended"


async def test_pipeline_preserves_peer_lease_and_cannot_revive_expired_call(call_world):
    w = call_world
    call = await w.service.start(w.alice, start_command(w.pair.id))
    await w.service.act(w.bob, action("accept", call.id))
    w.clock.advance(10)
    await w.service.renew(w.alice)
    renewed = await w.service.store.get(call.id, w.bob.user)
    assert renewed.caller_expires_at == w.clock() + timedelta(seconds=15)
    assert renewed.callee_expires_at == call.created_at + timedelta(seconds=15)
    assert renewed.expires_at == renewed.callee_expires_at
    w.clock.advance(6)
    await w.service.renew(w.bob)
    assert (await w.service.current(w.bob.user, call.id)).reason == "disconnected"
    assert (await w.service.store.get(call.id, uuid4())) is None


async def test_fixed_ring_deadline_is_not_extended_by_heartbeat_and_ttl_is_only_cleanup(call_world):
    w = call_world
    call = await w.service.start(w.alice, start_command(w.pair.id))
    for _ in range(2):
        w.clock.advance(10)
        await w.service.renew(w.alice)
    w.clock.advance(10)
    ended = await w.service.current(w.alice.user, call.id)
    assert ended.reason == "no_answer" and ended.revision == 1
    stored = await w.database.private_calls.find_one({"_id": call.id})
    assert stored["purge_at"] == ended.ended_at + timedelta(hours=24)
    assert "sdp" not in stored and "session_id" not in stored


async def test_expiry_cannot_overtake_a_concurrent_successful_renewal(call_world):
    w = call_world
    call = await w.service.start(w.alice, start_command(w.pair.id))
    w.clock.advance(10)
    await w.service.renew(w.alice)
    w.clock.advance(6)
    # This earlier read appears expired, but the stored deadline was renewed.
    current = await w.service.expire(call)
    assert current.state == "ringing" and current.expires_at > w.clock()


async def test_validator_forbids_signaling_or_identity_payload_storage(call_world):
    w = call_world
    call = await w.service.start(w.alice, start_command(w.pair.id))
    row = await w.migration.private_calls.find_one({"_id": call.id})
    for field in ("sdp", "signal", "session_id"):
        bad = deepcopy(row)
        bad.update({"_id": uuid4(), "request_id": uuid4(), field: "forbidden"})
        with pytest.raises(OperationFailure) as failure:
            await w.migration.private_calls.insert_one(bad)
        assert failure.value.code == 121


async def test_runtime_cannot_remove_call_history_or_change_indexes(call_world):
    w = call_world
    call = await w.service.start(w.alice, start_command(w.pair.id))
    for operation in (
        w.database.private_calls.delete_one({"_id": call.id}),
        w.database.private_calls.create_index("reason", name="forbidden_runtime_index"),
    ):
        with pytest.raises(OperationFailure) as failure:
            await operation
        assert failure.value.code == 13


async def test_each_ringing_transition_stages_exactly_one_content_free_event(call_world):
    w = call_world
    command = start_command(w.pair.id)
    call = await w.service.start(w.alice, command)
    await w.service.start(w.alice, command)
    assert await ring_events(w, call) == [("private_call_ringing", None)]
    row = await w.database.message_outbox.find_one({"payload.call_id": call.id})
    assert row["status"] == "pending" and "server_id" not in row
    assert set(row["payload"]) == {
        "call_id",
        "conversation_id",
        "caller_id",
        "callee_id",
        "started_at",
        "ring_deadline",
    }

    await w.service.act(w.bob, action("accept", call.id))
    await w.service.act(w.alice, action("end", call.id))
    assert await ring_events(w, call) == [
        ("private_call_ringing", None),
        ("private_call_ring_ended", "answered"),
    ]


@pytest.mark.parametrize(
    ("who", "kind", "outcome"),
    [("bob", "reject", "rejected"), ("alice", "end", "cancelled")],
)
async def test_decided_ring_end_stages_its_outcome(call_world, who, kind, outcome):
    w = call_world
    call = await w.service.start(w.alice, start_command(w.pair.id))
    await w.service.act(getattr(w, who), action(kind, call.id))
    await w.service.act(getattr(w, who), action(kind, call.id))
    assert (await ring_events(w, call))[1:] == [("private_call_ring_ended", outcome)]


async def test_unanswered_ring_stages_no_answer_once_across_workers(call_world):
    w = call_world
    call = await w.service.start(w.alice, start_command(w.pair.id))
    for _ in range(2):
        w.clock.advance(10)
        await w.service.renew(w.alice)
    w.clock.advance(10)
    await asyncio.gather(*(w.service.current(w.alice.user, call.id) for _ in range(4)))
    assert (await ring_events(w, call))[1:] == [("private_call_ring_ended", "no_answer")]


async def test_racing_answer_and_rejection_stage_one_ring_end(call_world):
    w = call_world
    call = await w.service.start(w.alice, start_command(w.pair.id))
    await asyncio.gather(
        w.service.act(w.bob, action("accept", call.id)),
        w.service.act(actor(w.bob.user), action("reject", call.id)),
        return_exceptions=True,
    )
    events = await ring_events(w, call)
    assert len(events) == 2 and events[1][1] in {"answered", "rejected"}
    final = await w.service.store.get(call.id, w.bob.user)
    assert (events[1][1] == "answered") == (final.state == "active")


async def test_busy_start_and_outbox_rejection_leave_no_call_or_event(call_world):
    w = call_world
    call = await w.service.start(w.alice, start_command(w.pair.id))
    with pytest.raises(CallError, match="busy"):
        await w.service.start(w.bob, start_command(w.pair.id))
    assert await w.database.message_outbox.count_documents({"payload.caller_id": w.bob.user}) == 0
    await w.service.act(w.alice, action("end", call.id))

    repository = w.service.store
    original = repository.outbox
    repository.outbox = w.database["private_calls"]  # rejects the outbox row shape
    try:
        with pytest.raises(CallError, match="unavailable"):
            await w.service.start(w.alice, start_command(w.pair.id))
    finally:
        repository.outbox = original
    assert await w.service.store.active(w.alice.user) is None
