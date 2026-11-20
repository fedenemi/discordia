"""Presence reads follow invalidations and stored deadlines, never an interval."""

import asyncio
from contextlib import asynccontextmanager
from uuid import uuid4

import pytest
from pymongo.errors import PyMongoError

from app.modules.realtime import presence as presence_module
from app.modules.realtime.presence import PresenceCoordinator

pytestmark = pytest.mark.asyncio


class Socket:
    def __init__(self):
        self.frames = []

    async def send_json(self, data):
        self.frames.append(data)

    async def close(self, code=1000):
        self.closed = code

    def of_type(self, kind):
        return [frame for frame in self.frames if frame["type"] == kind]


class Manager:
    def __init__(self):
        self.identities = {}

    def identity_for(self, socket):
        return self.identities.get(socket)

    @asynccontextmanager
    async def write_lock_for(self, _socket):
        yield

    def forget_identity(self, socket):
        self.identities.pop(socket, None)

    async def disconnect(self, socket):
        self.identities.pop(socket, None)


class Repository:
    """Answers from a script: live users, and seconds until time alone changes them."""

    def __init__(self):
        self.live = {}
        self.change_in = None
        self.reads = 0
        self.fail_reads = 0
        self.fail_removals = 0
        self.removed = []

    async def renew(self, *_args, **_kwargs):
        return None

    async def remove(self, connection_id):
        if self.fail_removals:
            self.fail_removals -= 1
            raise PyMongoError("test-only")
        self.removed.append(connection_id)

    async def activity_until_change(self, _users, _idle_seconds):
        self.reads += 1
        if self.fail_reads:
            self.fail_reads -= 1
            raise PyMongoError("test-only")
        return dict(self.live), self.change_in


class Preferences:
    async def get(self, users):
        return dict.fromkeys(users, "automatic")


class Adapter:
    def __init__(self):
        self.queues = {}
        self.released = []
        self.published = []

    async def start(self):
        return None

    async def close(self):
        return None

    async def publish(self, user_id, _body):
        self.published.append(user_id)

    async def subscribe(self, user_id):
        queue = self.queues.setdefault(user_id, asyncio.Queue())
        while True:
            yield await queue.get()

    async def release_subscription(self, user_id):
        self.released.append(user_id)

    def hint(self, user_id):
        self.queues[user_id].put_nowait("{}")


class Clock:
    """Move event-loop time forward so deadlines fire without real waiting."""

    def __init__(self, monkeypatch):
        loop = asyncio.get_running_loop()
        original = loop.time
        self.offset = 0.0
        monkeypatch.setattr(loop, "time", lambda: original() + self.offset)

    async def advance(self, seconds):
        self.offset += seconds
        await settle()


async def settle():
    for _ in range(20):
        await asyncio.sleep(0)


@pytest.fixture
async def world(monkeypatch):
    manager, repository, adapter = Manager(), Repository(), Adapter()
    coordinator = PresenceCoordinator(manager, repository, Preferences(), adapter, 300)
    await coordinator.start()
    clock = Clock(monkeypatch)
    socket = Socket()
    manager.identities[socket] = (uuid4(), uuid4())

    async def subscribe(users):
        subscription = uuid4()
        await coordinator.command(
            socket,
            {
                "type": "presence.subscribe.v1",
                "subscription_id": str(subscription),
                "user_ids": [str(user) for user in users],
            },
        )
        await settle()
        return subscription

    yield type(
        "World",
        (),
        {
            "coordinator": coordinator,
            "repository": repository,
            "adapter": adapter,
            "clock": clock,
            "socket": socket,
            "subscribe": staticmethod(subscribe),
        },
    )
    await coordinator.close()


async def test_an_observation_with_nothing_timed_is_never_read_again_by_the_clock(world):
    await world.subscribe([uuid4()])
    assert world.repository.reads == 1
    await world.clock.advance(3600)
    assert world.repository.reads == 1


async def test_an_invalidation_reads_only_then_and_reports_the_change(world):
    user = uuid4()
    await world.subscribe([user])
    world.repository.live = {user: True}
    world.adapter.hint(user)
    await settle()
    assert world.repository.reads == 2
    changed = world.socket.of_type("presence.changed.v1")
    assert changed[-1]["statuses"] == [{"user_id": str(user), "status": "online"}]


async def test_a_lease_that_runs_out_is_read_at_its_deadline_not_before(world):
    user = uuid4()
    world.repository.live, world.repository.change_in = {user: True}, 30.0
    await world.subscribe([user])
    assert world.repository.reads == 1
    await world.clock.advance(29)
    assert world.repository.reads == 1
    # The client stopped renewing: at the deadline the user is found offline.
    world.repository.live, world.repository.change_in = {}, None
    await world.clock.advance(1.5)
    assert world.repository.reads == 2
    changed = world.socket.of_type("presence.changed.v1")
    assert changed[-1]["statuses"] == [{"user_id": str(user), "status": "offline"}]
    await world.clock.advance(3600)
    assert world.repository.reads == 2


async def test_a_renewed_lease_moves_the_deadline_forward(world):
    user = uuid4()
    world.repository.live, world.repository.change_in = {user: True}, 30.0
    await world.subscribe([user])
    await world.clock.advance(20)
    world.adapter.hint(user)  # the observed client's heartbeat
    await settle()
    assert world.repository.reads == 2
    await world.clock.advance(20)  # past the first deadline, before the renewed one
    assert world.repository.reads == 2
    await world.clock.advance(11)
    assert world.repository.reads == 3


async def test_a_failed_read_is_retried_after_the_retry_delay(world):
    user = uuid4()
    world.repository.fail_reads = 1
    await world.subscribe([user])
    assert world.socket.of_type("presence.unavailable.v1")
    await world.clock.advance(presence_module.RETRY_SECONDS - 1)
    assert world.repository.reads == 1
    await world.clock.advance(1.5)
    assert world.repository.reads == 2
    assert world.socket.of_type("presence.snapshot.v1")


async def test_users_beyond_the_listener_bound_are_reread_after_the_retry_delay(world, monkeypatch):
    monkeypatch.setattr(presence_module, "MAX_HINT_LISTENERS", 1)
    first, second = uuid4(), uuid4()
    await world.subscribe([first])
    await world.subscribe([second])
    reads = world.repository.reads
    await world.clock.advance(presence_module.RETRY_SECONDS + 0.5)
    # Only the observation whose user has no listener is read again.
    assert world.repository.reads == reads + 1


async def test_unobserved_users_release_their_listener_without_waiting(world):
    user = uuid4()
    subscription = await world.subscribe([user])
    assert user in world.coordinator.listeners
    await world.coordinator.command(
        world.socket,
        {"type": "presence.unsubscribe.v1", "subscription_id": str(subscription)},
    )
    await settle()
    assert user not in world.coordinator.listeners
    assert world.adapter.released == [user]


async def test_a_failed_lease_cleanup_is_retried_until_it_succeeds(world):
    await world.coordinator.command(world.socket, {"type": "presence.heartbeat.v1", "active": True})
    state = world.coordinator.sockets[world.socket]
    world.repository.fail_removals = 1
    with pytest.raises(PyMongoError):
        await world.coordinator.disconnect(world.socket)
    await settle()
    assert world.repository.removed == []
    await world.clock.advance(presence_module.RETRY_SECONDS + 0.5)
    assert world.repository.removed == [state.connection_id]
    assert world.socket not in world.coordinator.sockets
