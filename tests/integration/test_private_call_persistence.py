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
