"""Verify visibility, cleanup and distributed observer presence without joining."""

from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from app.modules.realtime.adapter import FanoutPublishError, MemoryFanoutAdapter
from app.modules.realtime.voice import PRESENCE_TTL_SECONDS, VoiceError
from app.modules.realtime.voice_schemas import VoiceUnwatch, VoiceWatch
from tests.test_voice import Access, connect, eventually, join_command, process, signal


class ObserverAccess(Access):
    def __init__(self):
        super().__init__()
        self.hidden = set()

    async def can_observe_voice(self, user_id, channel_id, server_id):
        return (user_id, channel_id) not in self.hidden


def watch_command(server, channel):
    return VoiceWatch(type="voice_watch", request_id=uuid4(), server_id=server, channel_id=channel)


def unwatch_command(server, channel):
    return VoiceUnwatch(
        type="voice_unwatch", request_id=uuid4(), server_id=server, channel_id=channel
    )


def rosters(socket, channel):
    return [
        event
        for event in socket.events
        if event["type"] == "voice_presence" and event["channel_id"] == str(channel)
    ]


@pytest.fixture
async def observer_setup():
    access, bus = ObserverAccess(), MemoryFanoutAdapter()
    first, a = process(bus, access)
    second, b = process(bus, access)
    observer, user, session = connect(first)
    participant, _, _ = connect(second)
    server, channel = uuid4(), uuid4()
    yield first, a, second, b, access, observer, user, session, participant, server, channel
    await first.close()
    await second.close()


async def test_watch_empty_then_remote_join_and_final_leave(observer_setup):
    first, a, second, b, access, observer, user, _, participant, server, channel = observer_setup
    access.denied.add((user, channel))  # view is allowed, connect is not
    command = watch_command(server, channel)
    await a.watch(observer, command)
    assert rosters(observer, channel)[0]["participants"] == []
    assert rosters(observer, channel)[0]["request_id"] == str(command.request_id)
    assert not a.participants
    await b.join(participant, join_command(server, channel))
    await eventually(lambda: bool(rosters(observer, channel)[-1]["participants"]))
    public = b.participants[participant].public.model_dump(mode="json")
    assert rosters(observer, channel)[-1]["participants"] == [public]
    assert "session_id" not in str(observer.events)
    await second.disconnect(participant)
    await eventually(lambda: rosters(observer, channel)[-1]["participants"] == [])
    assert channel in a.rooms  # final departure must not discard observers
    await a.unwatch(observer, unwatch_command(server, channel))
    assert channel not in a.rooms
    assert first.identity_for(observer) is not None


async def test_switch_and_multiple_watches_without_signaling_access(observer_setup):
    _, a, _, b, _, observer, _, _, participant, server, channel = observer_setup
    destination = uuid4()
    await a.watch(observer, watch_command(server, channel))
    await a.watch(observer, watch_command(server, destination))
    await b.join(participant, join_command(server, channel))
    await eventually(lambda: bool(rosters(observer, channel)[-1]["participants"]))
    with pytest.raises(VoiceError, match="voice_stale_participant"):
        await a.signal(observer, signal(b.participants[participant], b.participants[participant]))
    await b.join(participant, join_command(server, destination))
    await eventually(lambda: bool(rosters(observer, destination)[-1]["participants"]))
    assert rosters(observer, channel)[-1]["participants"] == []
    assert not any(event["type"] == "voice_signal" for event in observer.events)


async def test_watch_existing_remote_room_discovers_initial_roster(observer_setup):
    _, a, _, b, _, observer, _, _, participant, server, channel = observer_setup
    await b.join(participant, join_command(server, channel))
    await a.watch(observer, watch_command(server, channel))
    await eventually(lambda: bool(rosters(observer, channel)[-1]["participants"]))
    assert len(rosters(observer, channel)[-1]["participants"]) == 1


async def test_observer_never_receives_directed_peer_signals(observer_setup):
    first, a, _, b, _, observer, _, _, participant, server, channel = observer_setup
    local_peer, _, _ = connect(first)
    await a.watch(observer, watch_command(server, channel))
    await a.join(local_peer, join_command(server, channel))
    await b.join(participant, join_command(server, channel))
    await eventually(lambda: len(rosters(observer, channel)[-1]["participants"]) == 2)
    await b.signal(participant, signal(b.participants[participant], a.participants[local_peer]))
    await eventually(lambda: any(e["type"] == "voice_signal" for e in local_peer.events))
    assert not any(e["type"] == "voice_signal" for e in observer.events)


async def test_denied_watch_does_not_bind_or_expose_roster(observer_setup):
    _, a, _, _, access, observer, user, _, _, server, channel = observer_setup
    access.hidden.add((user, channel))
    with pytest.raises(VoiceError, match="voice_forbidden"):
        await a.watch(observer, watch_command(server, channel))
    assert not a.rooms and not observer.events


async def test_visibility_loss_before_event_withdraws_watch(observer_setup):
    _, a, _, b, access, observer, user, _, participant, server, channel = observer_setup
    await a.watch(observer, watch_command(server, channel))
    access.hidden.add((user, channel))
    before = len(rosters(observer, channel))
    await b.join(participant, join_command(server, channel))
    await eventually(lambda: any(e["type"] == "voice_unwatched" for e in observer.events))
    assert len(rosters(observer, channel)) == before
    assert observer.events[-1]["reason"] == "access_revoked"
    assert not a.rooms


async def test_maintenance_withdraws_lost_visibility_without_disconnect(observer_setup):
    first, a, _, _, access, observer, user, _, _, server, channel = observer_setup
    await a.watch(observer, watch_command(server, channel))
    access.hidden.add((user, channel))
    await a.maintain()
    assert not a.rooms
    assert first.identity_for(observer) is not None
    assert observer.events[-1]["type"] == "voice_unwatched"


@pytest.mark.parametrize("revocation", ["session", "membership", "disconnect", "deletion"])
async def test_watch_cleanup_on_revocation_and_deletion(observer_setup, revocation):
    first, a, _, _, _, observer, user, session, _, server, channel = observer_setup
    await a.watch(observer, watch_command(server, channel))
    if revocation == "session":
        await first.handle_session_revocation(user, session)
    elif revocation == "membership":
        await first.handle_membership_revocation(user)
    elif revocation == "disconnect":
        await first.disconnect(observer)
    else:
        await a.close_channel(channel)
    assert not a.rooms
    assert not a.participants
    assert any(e["type"] == "voice_unwatched" for e in observer.events)


async def test_unwatch_is_retryable_and_does_not_leave_joined_room(observer_setup):
    _, a, _, _, _, observer, _, _, _, server, channel = observer_setup
    await a.join(observer, join_command(server, channel))
    participant = a.participants[observer]
    await a.watch(observer, watch_command(server, channel))
    for _ in range(2):
        await a.unwatch(observer, unwatch_command(server, channel))
        assert a.participants[observer] is participant
    assert channel in a.rooms
    assert observer not in a.rooms[channel].observers


async def test_watch_limit_and_repeat_are_per_socket(observer_setup, monkeypatch):
    first, a, _, _, _, observer, _, _, _, server, channel = observer_setup
    monkeypatch.setattr("app.modules.realtime.voice.MAX_WATCHED_CHANNELS", 1)
    await a.watch(observer, watch_command(server, channel))
    await a.watch(observer, watch_command(server, channel))
    with pytest.raises(VoiceError, match="voice_watch_limit"):
        await a.watch(observer, watch_command(server, uuid4()))
    other, _, _ = connect(first)
    await a.watch(other, watch_command(server, uuid4()))
    assert len(a.rooms) == 2


async def test_logout_wins_visibility_check_race(observer_setup):
    first, a, _, _, access, observer, _, _, _, server, channel = observer_setup

    async def revoke_during_check(*_):
        first.forget_identity(observer)
        return True

    access.can_observe_voice = revoke_during_check
    with pytest.raises(VoiceError, match="voice_forbidden"):
        await a.watch(observer, watch_command(server, channel))
    assert not a.rooms and not rosters(observer, channel)


async def test_logout_wins_discovery_await_race(observer_setup):
    first, a, _, _, _, observer, _, _, _, server, channel = observer_setup

    async def revoke_during_publish(*_):
        first.forget_identity(observer)

    a.adapter.publish = AsyncMock(side_effect=revoke_during_publish)
    await a.watch(observer, watch_command(server, channel))
    assert not a.rooms and not rosters(observer, channel)
    assert observer.events[-1]["type"] == "voice_unwatched"


async def test_broker_failure_withdraws_observers(observer_setup):
    _, a, _, _, _, observer, _, _, _, server, channel = observer_setup
    await a.watch(observer, watch_command(server, channel))
    a.adapter.publish = AsyncMock(side_effect=FanoutPublishError())
    await a.maintain()
    assert not a.rooms
    assert observer.events[-1]["reason"] == "unavailable"


async def test_expired_remote_roster_becomes_empty(observer_setup, monkeypatch):
    _, a, _, b, _, observer, _, _, participant, server, channel = observer_setup
    await a.watch(observer, watch_command(server, channel))
    await b.join(participant, join_command(server, channel))
    await eventually(lambda: bool(rosters(observer, channel)[-1]["participants"]))
    remote = next(iter(a.rooms[channel].remote.values()))
    monkeypatch.setattr(
        "app.modules.realtime.voice.monotonic",
        lambda: remote.received_at + PRESENCE_TTL_SECONDS + 1,
    )
    await a.maintain()
    assert rosters(observer, channel)[-1]["participants"] == []


async def test_server_rule_notice_rechecks_voice_observers(observer_setup):
    first, a, _, _, access, observer, user, _, _, server, channel = observer_setup
    await a.watch(observer, watch_command(server, channel))
    access.hidden.add((user, channel))
    await first.handle_navigation_changed(server, 2)
    assert channel not in a.rooms or observer not in a.rooms[channel].observers
    assert first.identity_for(observer) is not None and not observer.closed
