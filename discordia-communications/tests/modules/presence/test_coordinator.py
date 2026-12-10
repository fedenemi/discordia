import asyncio
from uuid import uuid4

import pytest

from app.integrations.activity_preferences import PreferencesUnavailable
from app.modules.realtime.adapter import MemoryFanoutAdapter
from app.modules.realtime.presence import PresenceCoordinator


class Manager:
    def __init__(self):
        self.identity = (uuid4(), uuid4())
        self.frames = []
        self.lock = asyncio.Lock()

    def identity_for(self, socket):
        return self.identity

    def write_lock_for(self, socket):
        return self.lock

    def forget_identity(self, socket):
        self.identity = None

    async def disconnect(self, socket):
        pass


class Socket:
    manager = None

    async def send_json(self, data):
        if self.manager is not None:
            self.manager.frames.append(data)

    async def close(self, code):
        pass


class Store:
    def __init__(self):
        self.live = {}
        self.entries = {}
        self.started = None
        self.continue_renew = None

    async def renew(self, connection, user, session, process, *, active):
        if self.started:
            self.started.set()
            await self.continue_renew.wait()
        self.entries[connection] = user
        self.live[user] = active

    async def remove(self, connection):
        user = self.entries.pop(connection, None)
        if user:
            self.live.pop(user, None)

    async def activity(self, users, idle):
        return {user: self.live[user] for user in users if user in self.live}

    async def activity_until_change(self, users, idle):
        # No stored deadline in these scenarios; tests/test_presence_coordinator.py covers them.
        return await self.activity(users, idle), None


class Preferences:
    def __init__(self):
        self.values = {}
        self.failed = False

    async def get(self, users):
        if self.failed:
            raise PreferencesUnavailable
        return {user: self.values[user] for user in users if user in self.values}


@pytest.fixture
def world():
    manager, store, preferences, socket = Manager(), Store(), Preferences(), Socket()
    coordinator = PresenceCoordinator(manager, store, preferences, MemoryFanoutAdapter(), 300)
    socket.manager = manager
    return coordinator, manager, store, preferences, socket


async def subscribe(coordinator, socket, subscription, users):
    await coordinator.command(
        socket,
        {
            "type": "presence.subscribe.v1",
            "subscription_id": str(subscription),
            "user_ids": [str(user) for user in users],
        },
    )


@pytest.mark.asyncio
async def test_snapshot_changes_invisibility_and_recovery(world):
    coordinator, manager, store, preferences, socket = world
    user, subscription = uuid4(), uuid4()
    preferences.values[user] = "automatic"
    store.live[user] = True
    await subscribe(coordinator, socket, subscription, [user])
    assert manager.frames[-1]["type"] == "presence.snapshot.v1"
    assert manager.frames[-1]["statuses"][0]["status"] == "online"
    preferences.values[user] = "invisible"
    await coordinator.refresh_user(user)
    assert manager.frames[-1]["type"] == "presence.changed.v1"
    assert manager.frames[-1]["statuses"][0]["status"] == "offline"
    preferences.failed = True
    await coordinator.refresh_user(user)
    assert manager.frames[-1]["type"] == "presence.unavailable.v1"
    preferences.failed = False
    await coordinator.refresh_user(user)
    assert manager.frames[-1]["type"] == "presence.snapshot.v1"
    assert [frame["sequence"] for frame in manager.frames] == ["1", "2", "3", "4"]
    await coordinator.close()


@pytest.mark.asyncio
async def test_listener_limit_preserves_reconciliation(world, monkeypatch):
    monkeypatch.setattr("app.modules.realtime.presence.MAX_HINT_LISTENERS", 1)
    coordinator, manager, store, preferences, socket = world
    first, second = uuid4(), uuid4()
    preferences.values.update({first: "automatic", second: "automatic"})
    await subscribe(coordinator, socket, uuid4(), [first, second])
    assert set(coordinator.listeners) == {first}
    store.live[second] = True
    await coordinator._refresh_socket(socket, coordinator.sockets[socket])
    assert manager.frames[-1]["statuses"] == [{"user_id": str(second), "status": "online"}]
    await coordinator.close()


@pytest.mark.asyncio
async def test_subscription_retry_conflict_and_unsubscribe(world):
    coordinator, manager, store, preferences, socket = world
    user, other, subscription = uuid4(), uuid4(), uuid4()
    await subscribe(coordinator, socket, subscription, [user])
    await subscribe(coordinator, socket, subscription, [user])
    assert [frame["type"] for frame in manager.frames] == ["presence.snapshot.v1"] * 2
    await subscribe(coordinator, socket, subscription, [other])
    assert manager.frames[-1]["code"] == "conflict"
    await coordinator.command(
        socket, {"type": "presence.unsubscribe.v1", "subscription_id": str(subscription)}
    )
    await coordinator.refresh_user(user)
    assert manager.frames[-1]["type"] == "presence.unsubscribed.v1"
    await coordinator.close()


@pytest.mark.asyncio
async def test_close_waits_for_pending_heartbeat_then_removes_lease(world):
    coordinator, manager, store, preferences, socket = world
    store.started, store.continue_renew = asyncio.Event(), asyncio.Event()
    heartbeat = asyncio.create_task(
        coordinator.command(socket, {"type": "presence.heartbeat.v1", "active": True})
    )
    await store.started.wait()
    closing = asyncio.create_task(coordinator.disconnect(socket))
    await asyncio.sleep(0)
    store.continue_renew.set()
    await asyncio.gather(heartbeat, closing)
    assert not store.entries
    assert not manager.frames
    await coordinator.close()


@pytest.mark.asyncio
async def test_invalid_controls_and_subscription_limit(world):
    coordinator, manager, store, preferences, socket = world
    await coordinator.command(socket, {"type": "presence.heartbeat.v1", "active": 1})
    assert manager.frames[-1]["code"] == "invalid_payload"
    await subscribe(coordinator, socket, uuid4(), [uuid4()] * 2)
    assert manager.frames[-1]["code"] == "invalid_payload"
    for _ in range(10):
        await subscribe(coordinator, socket, uuid4(), [uuid4()])
    await subscribe(coordinator, socket, uuid4(), [uuid4()])
    assert manager.frames[-1]["code"] == "limit_exceeded"
    await coordinator.close()


@pytest.mark.asyncio
async def test_old_preference_events_do_not_republish_or_expose_preferences(world):
    coordinator, manager, store, preferences, socket = world
    user, subscription = uuid4(), uuid4()
    preferences.values[user] = "automatic"
    store.live[user] = True
    await subscribe(coordinator, socket, subscription, [user])
    preferences.values[user] = "invisible"
    await coordinator.preference_changed(user, 2)
    assert manager.frames[-1]["statuses"][0]["status"] == "offline"
    count = len(manager.frames)
    await coordinator.preference_changed(user, 2)
    await coordinator.preference_changed(user, 1)
    assert len(manager.frames) == count
    assert "activity_preference" not in str(manager.frames)
    await coordinator.close()


@pytest.mark.asyncio
async def test_failed_users_read_invalidates_existing_positive_state(world):
    coordinator, manager, store, preferences, socket = world
    user, subscription = uuid4(), uuid4()
    store.live[user], preferences.values[user] = True, "automatic"
    await subscribe(coordinator, socket, subscription, [user])
    preferences.failed = True
    await coordinator.refresh_user(user)
    assert manager.frames[-1]["type"] == "presence.unavailable.v1"
    count = len(manager.frames)
    await coordinator.refresh_user(user)
    assert len(manager.frames) == count
    await coordinator.close()


@pytest.mark.asyncio
async def test_revocation_during_snapshot_does_not_send_stale_state(world):
    coordinator, manager, store, preferences, socket = world
    entered, release = asyncio.Event(), asyncio.Event()

    async def delayed(users):
        entered.set()
        await release.wait()
        return {users[0]: "automatic"}

    preferences.get = delayed
    user = uuid4()
    pending = asyncio.create_task(subscribe(coordinator, socket, uuid4(), [user]))
    await entered.wait()
    manager.identity = None
    closing = asyncio.create_task(coordinator.disconnect(socket))
    release.set()
    await asyncio.gather(pending, closing)
    assert manager.frames == []
    await coordinator.close()


@pytest.mark.asyncio
async def test_slow_socket_is_closed_and_lease_can_be_cleaned(world):
    coordinator, manager, store, preferences, socket = world
    closed = asyncio.Event()

    async def block_write(*args):
        await asyncio.Event().wait()

    async def close(code):
        closed.set()

    socket.send_json = block_write
    socket.close = close
    await coordinator.command(socket, {"type": "presence.heartbeat.v1", "active": True})
    assert closed.is_set()
    assert coordinator.sockets[socket].closing
    await coordinator.disconnect(socket)
    assert not store.entries
    await coordinator.close()


@pytest.mark.asyncio
async def test_disconnect_releases_identity_when_mongo_delete_fails_then_retries():
    from pymongo.errors import AutoReconnect

    from app.modules.realtime.manager import ConnectionManager

    class FailingStore(Store):
        failed = True

        async def remove(self, connection):
            if self.failed:
                self.failed = False
                raise AutoReconnect("unavailable")
            await super().remove(connection)

    manager = ConnectionManager(MemoryFanoutAdapter())
    store, socket = FailingStore(), Socket()
    coordinator = PresenceCoordinator(manager, store, Preferences(), MemoryFanoutAdapter(), 300)
    manager.presence = coordinator
    manager.connect(socket, uuid4(), uuid4())
    await coordinator.command(socket, {"type": "presence.heartbeat.v1", "active": True})
    with pytest.raises(AutoReconnect):
        await manager.disconnect(socket)
    assert manager.identity_for(socket) is None
    assert coordinator.sockets[socket].closing
    await coordinator.disconnect(socket)
    assert not store.entries
    await manager.close()


@pytest.mark.asyncio
async def test_revocation_while_waiting_for_writer_drops_snapshot(world):
    coordinator, manager, store, preferences, socket = world
    user = uuid4()
    preferences.values[user], store.live[user] = "automatic", True
    await manager.lock.acquire()
    pending = asyncio.create_task(subscribe(coordinator, socket, uuid4(), [user]))
    await asyncio.sleep(0)
    manager.identity = None
    manager.lock.release()
    await pending
    assert not manager.frames
    await coordinator.close()
