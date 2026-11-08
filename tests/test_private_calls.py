"""Exercise private-call policy, conflicting devices and socket cleanup without I/O.

The in-memory store models the atomic call contract, not MongoDB's index behavior.
Real index and pipeline guarantees are tested separately against isolated MongoDB.
"""

import asyncio
import json
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest
from fastapi import WebSocketDisconnect
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.core.factory import create_app
from app.modules.calls.schemas import CallAction, CallCommand, CallRecord, CallStart
from app.modules.calls.service import LEASE_SECONDS, CallActor, CallError, PrivateCalls
from app.modules.messages.deps import get_message_service
from app.modules.messages.direct_schemas import DirectConversation
from app.modules.messages.direct_service import DirectError, DirectService
from app.modules.realtime import router
from app.modules.realtime.adapter import FanoutPublishError, MemoryFanoutAdapter
from app.modules.realtime.manager import ConnectionManager
from app.modules.realtime.private_calls import PrivateCallSockets
from tests.test_voice import Socket, eventually


class Clock:
    def __init__(self):
        now = datetime.now(UTC)
        self.value = now.replace(microsecond=now.microsecond // 1000 * 1000)

    def __call__(self):
        return self.value

    def advance(self, seconds):
        self.value += timedelta(seconds=seconds)


class MemoryCalls:
    def __init__(self):
        self.rows = {}
        self.lock = asyncio.Lock()

    async def get(self, call_id, user):
        await asyncio.sleep(0)
        row = self.rows.get(call_id)
        return row if row is not None and user in row.participants else None

    async def active(self, user):
        await asyncio.sleep(0)
        return next(
            (
                row
                for row in self.rows.values()
                if user in row.participants and row.state != "ended"
            ),
            None,
        )

    async def attempt(self, user, request):
        await asyncio.sleep(0)
        return next(
            (
                row
                for row in self.rows.values()
                if row.caller_id == user and row.request_id == request
            ),
            None,
        )

    async def create(self, row):
        async with self.lock:
            prior = await self.attempt(row.caller_id, row.request_id)
            if prior is not None:
                if prior.conversation_id != row.conversation_id:
                    raise CallError("conflict")
                return prior
            for user in row.participants:
                if await self.active(user) is not None:
                    raise CallError("busy")
            self.rows[row.id] = row
            return row

    async def change(self, previous, changes, now, *, expired=False):
        async with self.lock:
            row = self.rows[previous.id]
            if (row.revision, row.state) != (previous.revision, previous.state):
                return None
            if (row.expires_at <= now) != expired:
                return None
            updated = row.model_copy(update={**changes, "revision": row.revision + 1})
            if updated.state != "ended":
                updated = self._expiry(updated)
            self.rows[row.id] = updated
            return updated

    @staticmethod
    def _expiry(row):
        peer = row.ring_deadline if row.state == "ringing" else row.callee_expires_at
        return row.model_copy(update={"expires_at": min(row.caller_expires_at, peer)})

    async def renew(self, call_id, endpoint, now):
        async with self.lock:
            row = self.rows[call_id]
            if row.state == "ended" or row.expires_at <= now:
                return
            field = "caller_expires_at" if endpoint == row.caller_endpoint else "callee_expires_at"
            self.rows[call_id] = self._expiry(
                row.model_copy(update={field: now + timedelta(seconds=LEASE_SECONDS)})
            )

    async def due(self, now):
        return [
            row for row in self.rows.values() if row.state != "ended" and row.expires_at <= now
        ][:100]


def actor(user):
    return CallActor(user, uuid4(), lambda: True)


def action(kind, call_id):
    return CallAction(type=f"call.{kind}.v1", request_id=uuid4(), call_id=call_id)


def start_command(conversation_id, request_id=None):
    return CallStart(
        type="call.start.v1", request_id=request_id or uuid4(), conversation_id=conversation_id
    )


def policy(store=None):
    alice, bob = uuid4(), uuid4()
    clock = Clock()
    conversation = DirectConversation(
        id=uuid4(),
        participants=(alice, bob),
        created_at=clock(),
        updated_at=clock(),
        last_sequence=1,
    )
    pairs = {conversation.id: conversation}

    async def find(conversation_id):
        return pairs.get(conversation_id)

    users = SimpleNamespace(allows_contact=AsyncMock(return_value=True))
    direct = DirectService(SimpleNamespace(conversation=find), users)
    service = PrivateCalls(store or MemoryCalls(), direct, clock=clock)
    return SimpleNamespace(
        service=service,
        direct=direct,
        users=users,
        clock=clock,
        pair=conversation,
        pairs=pairs,
        alice=actor(alice),
        bob=actor(bob),
    )


@pytest.fixture
def world():
    return policy()


async def test_start_needs_existing_dm_membership_and_current_directed_contact(world):
    s, a, pair = world.service, world.alice, world.pair
    for who, conversation in ((actor(uuid4()), pair.id), (a, uuid4())):
        with pytest.raises(DirectError, match="not_found"):
            await s.start(who, start_command(conversation))
    world.users.allows_contact.return_value = False
    with pytest.raises(CallError, match="not_found"):
        await s.start(a, start_command(pair.id))
    world.users.allows_contact.side_effect = DirectError("unavailable")
    with pytest.raises(DirectError, match="unavailable"):
        await s.start(a, start_command(pair.id))
    assert not s.store.rows
    world.users.allows_contact.assert_awaited_with(a.user, world.bob.user)


async def test_logout_during_contact_lookup_cannot_reserve_a_call(world):
    valid = True

    async def allowed(*_args):
        nonlocal valid
        valid = False
        return True

    world.users.allows_contact.side_effect = allowed
    a = CallActor(world.alice.user, uuid4(), lambda: valid)
    with pytest.raises(CallError, match="not_found"):
        await world.service.start(a, start_command(world.pair.id))
    assert not world.service.store.rows


async def test_matching_concurrent_start_replays_without_restarting_or_transferring(world):
    s, a, b = world.service, world.alice, world.bob
    command = start_command(world.pair.id)
    first, retry = await asyncio.gather(s.start(a, command), s.start(a, command))
    assert first.id == retry.id and len(s.store.rows) == 1
    await s.act(b, action("reject", first.id))
    world.users.allows_contact.side_effect = DirectError("unavailable")
    recovered = await s.start(actor(a.user), command)
    assert recovered.state == "ended" and recovered.caller_endpoint == a.endpoint
    with pytest.raises(CallError, match="conflict"):
        await s.start(a, start_command(uuid4(), command.request_id))


async def test_both_users_are_reserved_across_different_conversations(world):
    s = world.service
    await s.start(world.alice, start_command(world.pair.id))
    other = actor(uuid4())
    pair = world.pair.model_copy(
        update={"id": uuid4(), "participants": (other.user, world.bob.user)}
    )
    world.pairs[pair.id] = pair
    with pytest.raises(CallError, match="busy"):
        await s.start(other, start_command(pair.id))
    assert len(s.store.rows) == 1


async def test_first_answering_device_wins_and_siblings_cannot_signal_or_hang_up(world):
    s, a, b = world.service, world.alice, world.bob
    call = await s.start(a, start_command(world.pair.id))
    sibling = actor(b.user)
    results = await asyncio.gather(
        s.act(b, action("accept", call.id)),
        s.act(sibling, action("accept", call.id)),
        return_exceptions=True,
    )
    assert sum(isinstance(result, CallRecord) for result in results) == 1
    assert sum(isinstance(result, CallError) for result in results) == 1
    current = await s.current(a.user, call.id)
    winner, loser = (b, sibling) if current.callee_endpoint == b.endpoint else (sibling, b)
    assert (await s.act(winner, action("accept", call.id))).revision == 1
    for operation in (s.signal(loser, call.id), s.act(loser, action("end", call.id))):
        with pytest.raises(CallError, match="conflict"):
            await operation
    assert (await s.signal(winner, call.id)).state == "active"
    with pytest.raises(CallError, match="not_found"):
        await s.current(uuid4(), call.id)


async def test_block_added_while_ringing_prevents_accept_but_never_prevents_cancel(world):
    s, a, b = world.service, world.alice, world.bob
    call = await s.start(a, start_command(world.pair.id))
    world.users.allows_contact.return_value = False
    with pytest.raises(CallError, match="not_found"):
        await s.act(b, action("accept", call.id))
    world.users.allows_contact.side_effect = DirectError("unavailable")
    ended = await s.act(a, action("end", call.id))
    assert ended.reason == "cancelled"


@pytest.mark.parametrize("initiator", ["alice", "bob"])
async def test_either_selected_participant_can_end_without_ending_login(world, initiator):
    s, a, b = world.service, world.alice, world.bob
    call = await s.start(a, start_command(world.pair.id))
    await s.act(b, action("accept", call.id))
    world.users.allows_contact.side_effect = DirectError("unavailable")
    ended = await s.act(getattr(world, initiator), action("end", call.id))
    assert ended.state == "ended" and ended.reason == "hung_up" and ended.revision == 2
    assert (await s.act(a, action("end", call.id))) == ended
    assert await s.store.active(a.user) is None
    assert a.is_current() and b.is_current()


async def test_no_answer_deadline_and_expired_lease_are_application_rules(world):
    s, a = world.service, world.alice
    call = await s.start(a, start_command(world.pair.id))
    for _ in range(2):
        world.clock.advance(10)
        await s.renew(a)
    world.clock.advance(10)
    ended = await s.current(a.user, call.id)
    assert ended.reason == "no_answer"
    assert (ended.purge_at - ended.ended_at).total_seconds() == 86400
    fresh = await s.start(a, start_command(world.pair.id))
    assert fresh.id != call.id
    world.clock.advance(16)
    await s.renew(a)
    assert (await s.current(a.user, fresh.id)).reason == "disconnected"


async def test_one_endpoint_cannot_renew_a_dead_peer(world):
    s, a, b = world.service, world.alice, world.bob
    call = await s.start(a, start_command(world.pair.id))
    await s.act(b, action("accept", call.id))
    world.clock.advance(10)
    await s.renew(a)
    world.clock.advance(6)
    assert (await s.expire_due())[0].reason == "disconnected"
    assert (await s.act(b, action("accept", call.id))).state == "ended"


async def test_accept_racing_caller_end_cannot_leave_an_active_call(world):
    s, a, b = world.service, world.alice, world.bob
    call = await s.start(a, start_command(world.pair.id))
    await asyncio.gather(s.act(b, action("accept", call.id)), s.act(a, action("end", call.id)))
    assert (await s.current(a.user, call.id)).state == "ended"


@pytest.mark.parametrize("field", ["user_id", "session_id", "caller_id", "target_id"])
def test_client_identity_and_arbitrary_signal_destinations_are_rejected(field):
    command = start_command(uuid4()).model_dump(mode="json")
    command[field] = str(uuid4())
    with pytest.raises(ValidationError):
        CallCommand.validate_python(command)


@pytest.mark.parametrize(
    "signal",
    [
        {"type": "offer", "sdp": "x" * 16385},
        {"type": "ice", "candidate": "x" * 4097},
        {"type": "answer", "sdp": "", "extra": True},
    ],
)
def test_negotiation_is_bounded(signal):
    with pytest.raises(ValidationError):
        CallCommand.validate_python(
            {
                "type": "call.signal.v1",
                "request_id": str(uuid4()),
                "call_id": str(uuid4()),
                "signal": signal,
            }
        )


async def setup_socket(manager, calls, user, session=None):
    socket = Socket()
    session = session or uuid4()
    manager.connect(socket, user, session)
    await calls.connect(socket)
    return socket, session


def process(world, adapter):
    manager = ConnectionManager(MemoryFanoutAdapter())
    calls = PrivateCallSockets(manager, world.service, adapter)
    manager.calls = calls
    return manager, calls


@pytest.fixture
async def sockets(world):
    bus = MemoryFanoutAdapter()
    first, a = process(world, bus)
    second, b = process(world, bus)
    alice, alice_session = await setup_socket(first, a, world.alice.user)
    bob, _ = await setup_socket(second, b, world.bob.user)
    sibling, _ = await setup_socket(first, a, world.bob.user)
    yield SimpleNamespace(
        world=world,
        first=first,
        a=a,
        second=second,
        b=b,
        alice=alice,
        bob=bob,
        sibling=sibling,
        alice_session=alice_session,
    )
    await first.close()
    await second.close()


def states(socket, state):
    return [
        event
        for event in socket.events
        if event["type"] == "call.state.v1" and event["call"]["state"] == state
    ]


async def begin(sockets):
    command = start_command(sockets.world.pair.id)
    await sockets.a.handle(sockets.alice, command.model_dump(mode="json"))
    await eventually(lambda: bool(states(sockets.bob, "ringing")))
    return states(sockets.bob, "ringing")[-1]["call"]["id"]


async def test_ring_accept_signal_and_hang_up_reach_two_processes_and_all_tabs(sockets):
    t = sockets
    call_id = await begin(t)
    await eventually(lambda: bool(states(t.sibling, "ringing")))
    await t.b.handle(t.bob, action("accept", call_id).model_dump(mode="json"))
    await eventually(lambda: bool(states(t.alice, "active")))
    await t.a.handle(
        t.alice,
        {
            "type": "call.signal.v1",
            "request_id": str(uuid4()),
            "call_id": call_id,
            "signal": {"type": "offer", "sdp": "v=0"},
        },
    )
    await eventually(lambda: any(event["type"] == "call.signal.v1" for event in t.bob.events))
    assert not any(event["type"] == "call.signal.v1" for event in t.sibling.events)
    await t.b.handle(t.bob, action("end", call_id).model_dump(mode="json"))
    await eventually(lambda: bool(states(t.alice, "ended") and states(t.sibling, "ended")))
    assert t.first.identity_for(t.alice) is not None and not t.alice.closed
    record = next(iter(t.world.service.store.rows.values()))
    assert "sdp" not in str(record.model_dump()) and "session_id" not in record.public()


async def test_rejection_and_timeout_notify_caller_with_no_audio_session(sockets):
    t = sockets
    call_id = await begin(t)
    await t.b.handle(t.bob, action("reject", call_id).model_dump(mode="json"))
    await eventually(lambda: bool(states(t.alice, "ended")))
    assert states(t.alice, "ended")[-1]["call"]["reason"] == "rejected"
    await begin(t)
    for _ in range(2):
        t.world.clock.advance(10)
        await t.a.tick()
    t.world.clock.advance(10)
    await t.b.tick()
    await eventually(lambda: len(states(t.alice, "ended")) == 2)
    assert states(t.alice, "ended")[-1]["call"]["reason"] == "no_answer"


async def test_session_logout_ends_selected_call_but_preserves_another_login(sockets):
    t = sockets
    await begin(t)
    other, _ = await setup_socket(t.second, t.b, t.world.alice.user)
    await t.first.handle_session_revocation(t.world.alice.user, t.alice_session)
    await eventually(lambda: bool(states(t.bob, "ended")))
    assert t.alice.closed and not other.closed
    assert t.second.identity_for(other) is not None
    assert t.alice not in t.a.sockets


@pytest.mark.parametrize("mixed", [False, True])
@pytest.mark.parametrize("family", ["metadata", "notification"])
async def test_membership_loss_preserves_private_only_calls_during_community_admission(
    sockets, monkeypatch, mixed, family
):
    """Community eviction fences pending work without treating it as private logout."""
    t = sockets
    call_id = await begin(t)
    await t.b.handle(t.bob, action("accept", call_id).model_dump(mode="json"))
    community = t.alice if mixed else (await setup_socket(t.first, t.a, t.world.alice.user))[0]
    entered, finish = asyncio.Event(), asyncio.Event()

    async def admission(*_args):
        entered.set()
        await finish.wait()
        # Real coordinators fence late admission using this same manager identity.
        assert t.first.identity_for(community) is None
        return True

    if family == "metadata":
        monkeypatch.setattr(router, "_handle_metadata", admission)
        work = router._dispatch_chat_command(
            community,
            t.world.alice.user,
            {"type": "server.navigation.subscribe.v1"},
            AsyncMock(),
            AsyncMock(),
            t.first,
        )
    else:
        community.receive = AsyncMock(
            return_value={
                "type": "websocket.receive",
                "text": json.dumps({"type": "notification.subscribe.v1"}),
            }
        )
        t.first.notification_feed = SimpleNamespace(
            handle_control=admission, disconnect=AsyncMock(), close=AsyncMock()
        )
        work = router._receive_command_frame(community, t.first)
    task = asyncio.create_task(work)
    try:
        await asyncio.wait_for(entered.wait(), 1)
        await t.first.handle_membership_revocation(t.world.alice.user)
        current = await t.world.service.current(t.world.alice.user, UUID(call_id))
        assert current.state == ("ended" if mixed else "active")
        assert community.closed
        assert t.alice.closed is mixed
        if mixed:
            assert t.first.identity_for(t.alice) is None
        else:
            assert t.first.identity_for(t.alice) is not None
        assert not t.bob.closed
    finally:
        finish.set()
        await task


async def test_lost_state_publication_recovers_without_repeating_start(sockets):
    t = sockets
    original = t.a.adapter.publish

    async def lost(*_args):
        raise FanoutPublishError("unavailable")

    t.a.adapter.publish = lost
    await t.a.handle(t.alice, start_command(t.world.pair.id).model_dump(mode="json"))
    assert any(event["type"] == "call.ack.v1" for event in t.alice.events)
    assert t.alice.events[-1]["code"] == "delivery_unavailable"
    t.a.adapter.publish = original
    await t.b.tick()
    assert states(t.bob, "ringing")
    assert len(t.world.service.store.rows) == 1


async def test_disconnect_after_committed_insert_cleans_call_without_reviving_socket(sockets):
    t = sockets
    original = t.world.service.store.create

    async def concurrent_logout(record):
        result = await original(record)
        t.first.forget_identity(t.alice)
        return result

    t.world.service.store.create = concurrent_logout
    await t.a.handle(t.alice, start_command(t.world.pair.id).model_dump(mode="json"))
    assert next(iter(t.world.service.store.rows.values())).state == "ended"
    assert not any(event["type"] == "call.ack.v1" for event in t.alice.events)


async def test_stale_broker_signal_after_hang_up_is_not_delivered(sockets):
    t = sockets
    call_id = await begin(t)
    await t.b.handle(t.bob, action("accept", call_id).model_dump(mode="json"))
    record = await t.world.service.store.active(t.world.alice.user)
    await t.a.handle(t.alice, action("end", call_id).model_dump(mode="json"))
    from app.modules.calls.schemas import RoutedCallSignal

    signal = RoutedCallSignal(
        call_id=record.id,
        source_endpoint=record.caller_endpoint,
        target_endpoint=record.callee_endpoint,
        revision=record.revision,
        signal={"type": "offer", "sdp": "v=0"},
    )
    await t.b._receive(t.world.bob.user, signal)
    assert not any(event["type"] == "call.signal.v1" for event in t.bob.events)


async def test_failed_broker_cleanup_retains_a_retryable_fenced_endpoint(sockets):
    t = sockets
    await begin(t)
    original = t.b.adapter.release_subscription
    t.b.adapter.release_subscription = AsyncMock(side_effect=RuntimeError("test-only"))
    with pytest.raises(RuntimeError, match="test-only"):
        await t.b.disconnect(t.bob)
    assert t.bob in t.b.sockets and not t.b.sockets[t.bob].actor.is_current()
    t.b.adapter.release_subscription = original
    await t.b.disconnect(t.bob)
    assert t.bob not in t.b.sockets


async def test_signal_publication_failure_ends_call_instead_of_replaying_negotiation(sockets):
    t = sockets
    call_id = await begin(t)
    await t.b.handle(t.bob, action("accept", call_id).model_dump(mode="json"))
    original = t.a.adapter.publish

    async def fail(*_args):
        raise FanoutPublishError("unavailable")

    t.a.adapter.publish = fail
    await t.a.handle(
        t.alice,
        {
            "type": "call.signal.v1",
            "request_id": str(uuid4()),
            "call_id": call_id,
            "signal": {"type": "offer", "sdp": "v=0"},
        },
    )
    t.a.adapter.publish = original
    await t.b.tick()
    assert states(t.bob, "ended")[-1]["call"]["reason"] == "transport_unavailable"


async def test_listener_loss_fences_existing_and_new_call_admission(sockets):
    t = sockets
    await begin(t)
    task = t.b.listeners[t.world.bob.user]
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    original = t.b.adapter.subscribe

    async def ended(_user):
        if False:
            yield ""

    t.b.adapter.subscribe = ended
    t.b.listeners[t.world.bob.user] = asyncio.create_task(
        t.b._listen(t.world.bob.user, asyncio.Event())
    )
    await eventually(lambda: t.bob.closed)
    assert not t.b.sockets[t.bob].actor.is_current()
    newcomer = Socket()
    t.second.connect(newcomer, t.world.bob.user, uuid4())
    from app.modules.realtime.adapter import FanoutSubscriptionError

    with pytest.raises(FanoutSubscriptionError):
        await t.b.connect(newcomer)
    assert newcomer not in t.b.sockets
    t.b.adapter.subscribe = original


def test_existing_websocket_route_authenticates_dispatches_and_releases_calls(settings):
    w = policy()
    app = create_app(settings)
    manager, calls = process(w, MemoryFanoutAdapter())
    app.state.connection_manager = manager
    app.dependency_overrides[get_message_service] = lambda: None
    client = TestClient(app)
    with pytest.raises(WebSocketDisconnect) as rejected, client.websocket_connect("/ws"):
        pass
    assert rejected.value.code == 1008
    headers = {"X-Discordia-User-Id": str(w.alice.user), "X-Discordia-Session-Id": str(uuid4())}
    with client.websocket_connect("/ws", headers=headers) as socket:
        assert socket.receive_json()["type"] == "connected"
        assert socket.receive_json()["type"] == "call.ready.v1"
        command = start_command(w.pair.id).model_dump(mode="json")
        socket.send_json(command)
        while True:
            reply = socket.receive_json()
            if reply["type"] == "call.ack.v1":
                break
        assert reply["call"]["state"] == "ringing"
        assert reply["request_id"] == command["request_id"]
        socket.send_json({**command, "user_id": str(w.bob.user)})
        while True:
            reply = socket.receive_json()
            if reply["type"] == "call.error.v1":
                break
        assert reply["code"] == "invalid_request"
        # TestClient cancels its portal at context exit; let the route finish
        # the real asynchronous disconnect before tearing down that event loop.
        socket.close()
        socket.portal.call(eventually, lambda: not calls.sockets and not calls.listeners)
    assert not calls.sockets and not calls.listeners
    assert next(iter(w.service.store.rows.values())).state == "ended"


async def test_silent_broker_cannot_keep_renewing_selected_endpoints(sockets, monkeypatch):
    t = sockets
    call_id = await begin(t)
    await t.b.handle(t.bob, action("accept", call_id).model_dump(mode="json"))
    before = await t.world.service.store.active(t.world.alice.user)
    t.world.clock.advance(10)

    async def silent(*_args):
        raise FanoutPublishError("confirmation timed out")

    from app.modules.realtime import private_calls

    monkeypatch.setattr(private_calls, "MAINTENANCE_SECONDS", 0.001)
    monkeypatch.setattr(t.a.adapter, "publish", silent)
    await t.a.start()
    await eventually(lambda: t.alice.closed)
    current = await t.world.service.store.get(before.id, t.world.alice.user)
    assert current.state == "ended"
    assert current.caller_expires_at == before.caller_expires_at
