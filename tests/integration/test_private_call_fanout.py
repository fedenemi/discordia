"""Exercise call control and failures with two real MongoDB/RabbitMQ-backed instances."""

import asyncio
import os

import pytest

from app.integrations.fanout import RabbitMQFanoutAdapter
from tests.integration.test_private_call_persistence import call_world as call_world
from tests.integration.test_realtime_fanout import _settings
from tests.test_private_calls import action, process, setup_socket, start_command, states
from tests.test_voice import eventually

pytest_plugins = ["tests.integration.test_mongodb"]
pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        os.getenv("RUN_MONGODB_INTEGRATION_TESTS") != "1"
        or os.getenv("RUN_RABBITMQ_INTEGRATION_TESTS") != "1",
        reason="requires isolated MongoDB and RabbitMQ",
    ),
]


@pytest.fixture
async def call_processes(call_world):
    w = call_world
    settings = _settings()
    # Distinct repository/service objects share only MongoDB, never a Python lock.
    from types import SimpleNamespace

    from app.modules.calls.repository import CallRepository
    from app.modules.calls.service import PrivateCalls

    remote = SimpleNamespace(
        service=PrivateCalls(CallRepository(w.database), w.direct, clock=w.clock)
    )
    first, a = process(w, RabbitMQFanoutAdapter(settings, topic_prefix="call.user"))
    second, b = process(remote, RabbitMQFanoutAdapter(settings, topic_prefix="call.user"))
    await a.adapter.start()
    await b.adapter.start()
    alice, session = await setup_socket(first, a, w.alice.user)
    bob, _ = await setup_socket(second, b, w.bob.user)
    sibling, _ = await setup_socket(first, a, w.bob.user)
    yield w, first, a, second, b, alice, session, bob, sibling
    await first.close()
    await second.close()


async def test_two_instances_ring_race_answer_negotiate_and_revoke_selected_session(call_processes):
    w, first, a, second, b, alice, session, bob, sibling = call_processes
    await a.handle(alice, start_command(w.pair.id).model_dump(mode="json"))
    await eventually(lambda: bool(states(bob, "ringing") and states(sibling, "ringing")))
    call_id = states(bob, "ringing")[-1]["call"]["id"]
    await asyncio.gather(
        b.handle(bob, action("accept", call_id).model_dump(mode="json")),
        a.handle(sibling, action("accept", call_id).model_dump(mode="json")),
    )
    await eventually(lambda: bool(states(alice, "active")))
    assert (
        sum(
            any(event.get("code") == "conflict" for event in socket.events)
            for socket in (bob, sibling)
        )
        == 1
    )
    selected = (
        bob
        if states(alice, "active")[-1]["call"]["callee_endpoint"]
        == (str(b.sockets[bob].actor.endpoint))
        else sibling
    )
    await a.handle(
        alice,
        {
            "type": "call.signal.v1",
            "request_id": str(w.alice.endpoint),
            "call_id": call_id,
            "signal": {"type": "offer", "sdp": "v=0"},
        },
    )
    await eventually(lambda: any(event["type"] == "call.signal.v1" for event in selected.events))
    # Unrelated community loss must preserve this Mongo-backed selected call
    # and its live personal RabbitMQ bindings; actual Users logout still ends it.
    await first.handle_membership_revocation(w.alice.user)
    await second.handle_membership_revocation(w.bob.user)
    assert (await w.service.current(w.alice.user)).state == "active"
    assert not alice.closed and not bob.closed and not sibling.closed
    await first.handle_session_revocation(w.alice.user, session)
    await eventually(lambda: bool(states(bob, "ended")))
    assert alice.closed and second.identity_for(bob) is not None


async def test_dead_process_lease_expires_without_a_departure_notice(call_processes):
    w, _, a, _, b, alice, _, bob, _ = call_processes
    await a.handle(alice, start_command(w.pair.id).model_dump(mode="json"))
    await eventually(lambda: bool(states(bob, "ringing")))
    call_id = states(bob, "ringing")[-1]["call"]["id"]
    await b.handle(bob, action("accept", call_id).model_dump(mode="json"))
    # A stops renewing; B cannot keep A's selected endpoint alive on its own.
    w.clock.advance(16)
    await b.tick()
    assert states(bob, "ended")[-1]["call"]["reason"] == "disconnected"


async def test_lost_broker_hint_recovers_current_state_from_mongodb(call_processes, monkeypatch):
    w, _, a, _, b, alice, _, bob, _ = call_processes

    async def lose_hint(*_args):
        from app.modules.realtime.adapter import FanoutPublishError

        raise FanoutPublishError("unavailable")

    with monkeypatch.context() as patch:
        patch.setattr(a.adapter, "publish", lose_hint)
        await a.handle(alice, start_command(w.pair.id).model_dump(mode="json"))
    assert alice.events[-1]["code"] == "delivery_unavailable"
    await b.tick()
    assert states(bob, "ringing")
    assert await w.database.private_calls.count_documents({"caller_id": w.alice.user}) == 1


async def test_real_personal_broker_connection_loss_ends_selected_call(call_processes):
    w, _, a, _, b, alice, _, bob, _ = call_processes
    await a.handle(alice, start_command(w.pair.id).model_dump(mode="json"))
    await eventually(lambda: bool(states(bob, "ringing")))
    call_id = states(bob, "ringing")[-1]["call"]["id"]
    await b.handle(bob, action("accept", call_id).model_dump(mode="json"))
    await b.adapter._connection.close()
    await eventually(lambda: bob.closed)
    await a.tick()
    assert states(alice, "ended")[-1]["call"]["reason"] == "disconnected"
