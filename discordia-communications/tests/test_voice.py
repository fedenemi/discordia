"""Exercise room lifecycle, current permissions and transient distributed discovery."""

import asyncio
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from app.integrations.channel_access import ChannelAccessAdmission, ChannelAccessUnavailable
from app.modules.realtime.adapter import FanoutPublishError, MemoryFanoutAdapter
from app.modules.realtime.manager import ConnectionManager
from app.modules.realtime.voice import PRESENCE_TTL_SECONDS, VoiceError, VoiceRooms
from app.modules.realtime.voice_schemas import (
    DescriptionSignal,
    Participant,
    Presence,
    VoiceJoin,
    VoiceLeave,
    VoiceSignal,
)


class Socket:
    def __init__(self):
        self.events = []
        self.closed = False

    async def send_json(self, value):
        if self.closed:
            raise RuntimeError("closed")
        self.events.append(value)

    async def close(self, code):
        self.closed = True


class Access:
    def __init__(self):
        self.denied = set()
        self.moderation_denied = set()
        self.speak_denied = set()
        self.outage = False
        self.calls = 0

    async def can_connect_voice(self, user_id, channel_id, server_id):
        self.calls += 1
        if self.outage:
            raise ChannelAccessUnavailable("Servers is unavailable")
        return (user_id, channel_id) not in self.denied

    async def can_speak(self, user_id, channel_id, server_id):
        self.calls += 1
        if self.outage:
            raise ChannelAccessUnavailable("Servers is unavailable")
        return (user_id, channel_id) not in self.moderation_denied | self.speak_denied

    async def resolve_voice_admission(self, user_id, channel_id, server_id):
        if (
            await self.can_connect_voice(user_id, channel_id, server_id)
            and (user_id, channel_id) not in self.moderation_denied
        ):
            return ChannelAccessAdmission(server_id=server_id, access_version=None)
        return None


def process(bus, access):
    manager = ConnectionManager(MemoryFanoutAdapter())
    voice = VoiceRooms(bus, access, manager)
    manager.voice = voice
    return manager, voice


def connect(manager):
    socket, user, session = Socket(), uuid4(), uuid4()
    manager.connect(socket, user, session)
    return socket, user, session


def join_command(server, channel):
    return VoiceJoin(
        type="voice_join",
        request_id=uuid4(),
        server_id=server,
        channel_id=channel,
        supports_listen_only=True,
    )


def signal(sender, target):
    return VoiceSignal(
        type="voice_signal",
        request_id=uuid4(),
        participant_id=sender.public.participant_id,
        target_id=target.public.participant_id,
        signal=DescriptionSignal(type="offer", sdp="v=0\r\n"),
    )


def expire_grants(*rooms):
    """Simulate the signal grant window passing, so the next signal asks Servers."""
    for room in rooms:
        for participant in room.participants.values():
            participant.signal_grant_until = 0.0


async def eventually(predicate):
    async with asyncio.timeout(2):
        while not predicate():
            await asyncio.sleep(0.001)


@pytest.fixture
async def setup():
    bus, access = MemoryFanoutAdapter(), Access()
    first, a = process(bus, access)
    second, b = process(bus, access)
    alice, alice_id, session = connect(first)
    bob, bob_id, _ = connect(second)
    server, channel = uuid4(), uuid4()
    yield first, a, second, b, access, alice, alice_id, session, bob, bob_id, server, channel
    await first.close()
    await second.close()


async def enter_pair(setup):
    _, a, _, b, _, alice, _, _, bob, _, server, channel = setup
    await a.join(alice, join_command(server, channel))
    await b.join(bob, join_command(server, channel))
    await eventually(lambda: len(a._roster(channel)) == len(b._roster(channel)) == 2)
    return a.participants[alice], b.participants[bob]


async def test_two_instances_discover_and_deliver_only_to_target(setup):
    _, a, _, b, _, alice, _, _, bob, _, _, channel = setup
    sender, target = await enter_pair(setup)
    command = signal(sender, target)
    await a.signal(alice, command)
    await eventually(lambda: any(e["type"] == "voice_signal" for e in bob.events))
    received = next(e for e in bob.events if e["type"] == "voice_signal")
    assert received["participant_id"] == str(sender.public.participant_id)
    assert received["target_id"] == str(target.public.participant_id)
    assert received["signal"] == {"type": "offer", "sdp": "v=0\r\n"}
    assert not any(e["type"] == "voice_signal" for e in alice.events)
    assert alice.events[0]["type"] == "voice_joined"
    assert "session_id" not in str(alice.events + bob.events)
    assert len(b._roster(channel)) == 2


async def test_denial_and_denied_switch_preserve_existing_room(setup):
    _, a, _, _, access, alice, user, _, _, _, server, channel = setup
    access.denied.add((user, channel))
    with pytest.raises(VoiceError, match="voice_forbidden"):
        await a.join(alice, join_command(server, channel))
    assert not a.rooms and not a.participants
    access.denied.clear()
    await a.join(alice, join_command(server, channel))
    before = a.participants[alice]
    destination = uuid4()
    access.denied.add((user, destination))
    with pytest.raises(VoiceError, match="voice_forbidden"):
        await a.join(alice, join_command(server, destination))
    assert a.participants[alice] is before


async def test_moderation_denial_blocks_join_and_signal_without_closing_socket(setup):
    """Mute removes voice participation while preserving the authenticated socket."""
    first, a, _, b, access, alice, user, _, bob, _, server, channel = setup
    access.moderation_denied.add((user, channel))
    with pytest.raises(VoiceError, match="voice_forbidden"):
        await a.join(alice, join_command(server, channel))
    assert first.identity_for(alice) is not None and not alice.closed

    access.moderation_denied.clear()
    sender, target = await enter_pair(setup)
    access.moderation_denied.add((user, channel))
    expire_grants(a)
    with pytest.raises(VoiceError, match="voice_forbidden"):
        await a.signal(alice, signal(sender, target))

    await eventually(lambda: len(b._roster(channel)) == 1)
    assert alice not in a.participants and bob in b.participants
    assert first.identity_for(alice) is not None and not alice.closed
    assert [event for event in alice.events if event["type"] == "voice_left"][-1][
        "reason"
    ] == "access_revoked"


async def test_permission_invalidation_requeries_only_affected_user_and_server(setup):
    """Duplicate or stale events carry no authority beyond triggering a fresh decision."""
    first, a, _, b, access, alice, user, _, bob, bob_id, server, channel = setup
    sender, target = await enter_pair(setup)
    other_socket = Socket()
    other_server, other_channel = uuid4(), uuid4()
    first.connect(other_socket, user, uuid4())
    await a.join(other_socket, join_command(other_server, other_channel))
    access.moderation_denied.add((user, channel))

    await first.handle_permissions_changed(user, server)
    await first.handle_permissions_changed(user, server)
    await eventually(lambda: len(b._roster(channel)) == 1)

    assert alice not in a.participants and bob in b.participants
    assert other_socket in a.participants
    assert first.identity_for(alice) is not None and not alice.closed
    assert b.connections.identity_for(bob) is not None and not bob.closed

    access.moderation_denied.clear()
    await first.handle_permissions_changed(user, server)
    await first.handle_permissions_changed(uuid4(), server)
    await first.handle_permissions_changed(bob_id, uuid4())
    assert bob in b.participants

    await a.join(alice, join_command(server, channel))
    replacement = a.participants[alice]
    await eventually(lambda: target.public.participant_id in a._roster(channel))
    await a.signal(alice, signal(replacement, target))
    await eventually(lambda: any(event["type"] == "voice_signal" for event in bob.events))
    assert sender.public.participant_id != replacement.public.participant_id


async def test_server_deletion_withdraws_only_matching_voice_resources(setup):
    """Keep the socket and unrelated server call while removing the deleted scope."""
    first, voice, _, _, _, alice, user, _, _, _, server, channel = setup
    other_socket, other_server, other_channel = Socket(), uuid4(), uuid4()
    first.connect(other_socket, user, uuid4())
    await voice.join(alice, join_command(server, channel))
    await voice.join(other_socket, join_command(other_server, other_channel))

    affected = await voice.close_server(server)

    assert affected == {alice}
    assert alice not in voice.participants and channel not in voice.rooms
    assert other_socket in voice.participants and other_channel in voice.rooms
    assert first.identity_for(alice) is not None and not alice.closed
    assert [event for event in alice.events if event["type"] == "voice_left"][-1][
        "reason"
    ] == "server_deleted"


async def test_switch_removes_old_presence_and_fences_old_signals(setup):
    _, a, _, b, _, alice, _, _, bob, _, server, channel = setup
    sender, target = await enter_pair(setup)
    old = signal(sender, target)
    await a.join(alice, join_command(server, uuid4()))
    await eventually(lambda: len(b._roster(channel)) == 1)
    assert b._roster(channel) == {target.public.participant_id: target.public}
    with pytest.raises(VoiceError, match="voice_stale_participant"):
        await a.signal(alice, old)
    with pytest.raises(VoiceError, match="voice_peer_unavailable"):
        await a.signal(alice, signal(a.participants[alice], b.participants[bob]))
    assert [e for e in alice.events if e["type"] == "voice_left"][-1]["reason"] == "switched"


async def test_repeat_join_and_repeat_leave_are_idempotent(setup):
    _, a, _, _, _, alice, _, _, _, _, server, channel = setup
    command = join_command(server, channel)
    await a.join(alice, command)
    participant = a.participants[alice]
    await a.join(alice, command)
    assert a.participants[alice] is participant
    leave = VoiceLeave(
        type="voice_leave", request_id=uuid4(), participant_id=participant.public.participant_id
    )
    await a.leave(alice, leave)
    await a.leave(alice, leave)
    assert not a.rooms and not a.participants
    await a.join(alice, join_command(server, channel))
    with pytest.raises(VoiceError, match="voice_stale_participant"):
        await a.leave(alice, leave)
    assert alice in a.participants


async def test_disconnect_and_revocation_withdraw_remote_presence(setup):
    first, a, _, b, _, alice, user, session, _, _, _, channel = setup
    await enter_pair(setup)
    await first.handle_session_revocation(user, session)
    await eventually(lambda: len(b._roster(channel)) == 1)
    assert not a.participants and alice.closed
    assert first.identity_for(alice) is None


async def test_role_loss_stops_sender_and_receiver(setup):
    _, a, _, b, access, alice, user, _, bob, bob_id, _, channel = setup
    sender, target = await enter_pair(setup)
    access.moderation_denied.add((bob_id, channel))
    expire_grants(b)
    await a.signal(alice, signal(sender, target))
    await eventually(lambda: bob not in b.participants)
    assert not any(e["type"] == "voice_signal" for e in bob.events)
    access.moderation_denied.add((user, channel))
    expire_grants(a)
    with pytest.raises(VoiceError, match="voice_forbidden"):
        await a.signal(alice, signal(sender, target))
    assert alice not in a.participants


async def test_permission_event_evicts_while_the_lease_timer_asks_servers_nothing(setup):
    _, a, _, _, access, alice, user, _, _, _, server, channel = setup
    await a.join(alice, join_command(server, channel))
    access.moderation_denied.add((user, channel))
    # The timer only maintains leases; it no longer polls Servers for permissions.
    await a.maintain()
    assert alice in a.participants
    await a.revalidate_user(user, server)
    assert not a.participants
    assert alice.events[-1]["reason"] == "access_revoked"


async def test_dead_instance_expires_and_old_snapshot_cannot_restore_it(setup, monkeypatch):
    _, a, _, b, _, alice, _, _, _, _, _, channel = setup
    await enter_pair(setup)
    remote = b.rooms[channel].remote[a.instance_id]
    snapshot = remote.snapshot
    monkeypatch.setattr(
        "app.modules.realtime.voice.monotonic",
        lambda: remote.received_at + PRESENCE_TTL_SECONDS + 1,
    )
    # No more renewals from A: equivalent to a killed process that cannot announce leave.
    await b.maintain()
    assert len(b._roster(channel)) == 1
    await b._receive_presence(b.rooms[channel], snapshot)
    assert len(b._roster(channel)) == 1
    assert alice in a.participants  # Remote expiry does not mutate another process.


async def test_join_losing_race_to_revocation_does_not_resurrect_socket(setup):
    first, a, _, _, access, alice, user, session, _, _, server, channel = setup
    entered, release = asyncio.Event(), asyncio.Event()

    async def delayed(*args):
        entered.set()
        await release.wait()
        return True

    access.can_connect_voice = delayed
    joining = asyncio.create_task(a.join(alice, join_command(server, channel)))
    await entered.wait()
    revoking = asyncio.create_task(first.handle_session_revocation(user, session))
    await asyncio.sleep(0)
    release.set()
    with pytest.raises(VoiceError, match="voice_forbidden"):
        await joining
    await revoking
    assert not a.participants and alice.closed


async def test_join_suspended_during_room_setup_never_publishes_presence(setup, monkeypatch):
    """A suspension fence after broker setup must stop admission before presence."""
    first, a, _, _, _, alice, _, _, _, _, server, channel = setup
    preparation_started = asyncio.Event()
    finish_preparation = asyncio.Event()
    original_prepare = a.adapter.prepare_subscription
    original_publish = a.adapter.publish

    async def delayed_prepare(channel_id):
        preparation_started.set()
        await finish_preparation.wait()
        await original_prepare(channel_id)

    publish = AsyncMock(wraps=original_publish)
    monkeypatch.setattr(a.adapter, "prepare_subscription", delayed_prepare)
    monkeypatch.setattr(a.adapter, "publish", publish)

    joining = asyncio.create_task(a.join(alice, join_command(server, channel)))
    await preparation_started.wait()
    suspending = asyncio.create_task(
        first.handle_server_access_changed(server, suspended=True, access_version=1)
    )
    while not first.server_is_suspended(server):
        await asyncio.sleep(0)
    finish_preparation.set()

    with pytest.raises(VoiceError, match="voice_forbidden"):
        await joining
    await suspending

    publish.assert_not_awaited()
    assert alice not in a.participants
    assert channel not in a.rooms


async def test_failed_broker_withdraws_room_without_claiming_join_success(setup, monkeypatch):
    _, a, _, _, _, alice, _, _, _, _, server, channel = setup
    monkeypatch.setattr(a.adapter, "publish", AsyncMock(side_effect=FanoutPublishError()))
    with pytest.raises(VoiceError, match="voice_unavailable"):
        await a.join(alice, join_command(server, channel))
    assert not a.rooms and not a.participants
    assert not any(e["type"] == "voice_joined" for e in alice.events)


async def test_channel_deletion_and_disconnect_cleanup(setup):
    first, a, _, _, _, alice, _, _, _, _, server, channel = setup
    await a.join(alice, join_command(server, channel))
    await first.handle_channel_deletion(channel, server, uuid4())
    assert not a.participants and not a.rooms
    assert alice.events[-1]["reason"] == "channel_deleted"
    await a.join(alice, join_command(server, uuid4()))
    await first.disconnect(alice)
    assert not a.participants and not a.rooms


async def test_server_suspension_closes_only_that_server_rooms(setup):
    """Suspending a server withdraws its rooms while other servers keep talking."""
    first, a, _, _, _, alice, alice_id, alice_session, _, _, server, channel = setup
    outsider = Socket()
    first.connect(outsider, uuid4(), uuid4())
    other_server, other_channel = uuid4(), uuid4()
    await a.join(alice, join_command(server, channel))
    await a.join(outsider, join_command(other_server, other_channel))

    await first.handle_server_access_changed(server, suspended=True, access_version=1)

    assert alice not in a.participants
    assert channel not in a.rooms
    assert alice.events[-1]["reason"] == "server_suspended"
    assert alice.closed
    assert outsider in a.participants
    assert other_channel in a.rooms

    with pytest.raises(VoiceError, match="voice_forbidden"):
        await a.join(alice, join_command(server, channel))

    await first.handle_server_access_changed(server, suspended=False, access_version=2)
    reconnected = Socket()
    first.connect(reconnected, alice_id, alice_session)
    await a.join(reconnected, join_command(server, channel))
    assert reconnected in a.participants


async def test_newer_voice_admission_heals_a_stale_local_suspension(setup):
    """Current Servers state can supersede an older redelivered local event."""
    first, a, _, _, access, alice, _, _, _, _, server, channel = setup
    await first.handle_server_access_changed(server, suspended=True, access_version=5)

    async def current_admission(*args):
        return ChannelAccessAdmission(server_id=server, access_version=6)

    access.resolve_voice_admission = current_admission
    await a.join(alice, join_command(server, channel))

    assert not first.server_is_suspended(server)
    assert alice in a.participants


async def test_server_suspension_wins_an_inflight_voice_signal(setup):
    """The local fence gives a racing signal the suspension reason, not a stale grant."""
    first, a, _, _, access, alice, _, _, _, _, server, _ = setup
    sender, target = await enter_pair(setup)
    entered, release = asyncio.Event(), asyncio.Event()

    async def delayed_permission(*args):
        entered.set()
        await release.wait()
        return True

    access.can_connect_voice = delayed_permission
    expire_grants(a)
    signaling = asyncio.create_task(a.signal(alice, signal(sender, target)))
    await entered.wait()
    suspending = asyncio.create_task(
        first.handle_server_access_changed(server, suspended=True, access_version=1)
    )
    await asyncio.sleep(0)
    release.set()
    with pytest.raises(VoiceError, match="voice_forbidden"):
        await signaling
    await suspending

    assert alice not in a.participants
    assert alice.events[-1]["reason"] == "server_suspended"


async def test_two_sessions_same_user_are_independent(setup):
    first, a, _, _, _, alice, user, session, _, _, server, channel = setup
    other = Socket()
    first.connect(other, user, uuid4())
    await a.join(alice, join_command(server, channel))
    await a.join(other, join_command(server, channel))
    assert (
        a.participants[alice].public.participant_id != a.participants[other].public.participant_id
    )
    await first.handle_session_revocation(user, session)
    assert other in a.participants and not other.closed


async def test_presence_duplicate_and_wrong_server_are_not_applied(setup):
    _, a, _, _, _, alice, _, _, _, _, server, channel = setup
    await a.join(alice, join_command(server, channel))
    instance = uuid4()
    latest = Presence(
        instance_id=instance, server_id=server, channel_id=channel, sequence=2, participants=[]
    )
    await a._receive_presence(a.rooms[channel], latest)
    older = latest.model_copy(
        update={
            "sequence": 1,
            "participants": [Participant(participant_id=uuid4(), user_id=uuid4())],
        }
    )
    await a.adapter.publish(channel, older.model_dump_json())
    wrong = older.model_copy(update={"sequence": 3, "server_id": uuid4()})
    await a.adapter.publish(channel, wrong.model_dump_json())
    await asyncio.sleep(0.01)
    assert len(a._roster(channel)) == 1


async def test_unjoined_and_self_targeted_signals_are_rejected(setup):
    first, a, _, b, _, alice, _, _, bob, _, _, _ = setup
    sender, target = await enter_pair(setup)
    outsider, _, _ = connect(first)
    with pytest.raises(VoiceError, match="voice_stale_participant"):
        await a.signal(outsider, signal(sender, target))
    with pytest.raises(VoiceError, match="voice_peer_unavailable"):
        await a.signal(alice, signal(sender, sender))
    assert outsider.events == []
    assert b.participants[bob] is target


async def test_subscription_failure_preserves_previous_room(setup, monkeypatch):
    from app.modules.realtime.adapter import FanoutSubscriptionError

    _, a, _, _, _, alice, _, _, _, _, server, channel = setup
    await a.join(alice, join_command(server, channel))
    previous = a.participants[alice]
    monkeypatch.setattr(
        a.adapter, "prepare_subscription", AsyncMock(side_effect=FanoutSubscriptionError())
    )
    with pytest.raises(VoiceError, match="voice_unavailable"):
        await a.join(alice, join_command(server, uuid4()))
    assert a.participants[alice] is previous


async def test_failed_cleanup_must_be_retried_before_readmission(setup, monkeypatch):
    _, a, _, _, _, alice, _, _, _, _, server, channel = setup
    await a.join(alice, join_command(server, channel))
    release = AsyncMock(side_effect=RuntimeError("unavailable"))
    monkeypatch.setattr(a.adapter, "release_subscription", release)
    await a.disconnect(alice)
    assert not a.participants and channel in a._pending_release
    with pytest.raises(VoiceError, match="voice_unavailable"):
        await a.join(alice, join_command(server, channel))
    release.side_effect = None
    await a.join(alice, join_command(server, channel))
    assert channel not in a._pending_release and alice in a.participants


async def test_stalled_socket_cannot_keep_room_transition_locked(setup, monkeypatch):
    _, a, _, _, _, alice, _, _, _, _, server, channel = setup
    monkeypatch.setattr("app.modules.realtime.voice.SOCKET_WRITE_SECONDS", 0.01)

    async def stalled(_):
        await asyncio.Event().wait()

    alice.send_json = stalled
    with pytest.raises(VoiceError, match="voice_unavailable"):
        await a.join(alice, join_command(server, channel))
    assert not a.participants and not a.rooms


async def test_invalid_broker_envelope_does_not_break_room(setup):
    _, a, _, _, _, alice, _, _, _, _, server, channel = setup
    await a.join(alice, join_command(server, channel))
    await a.adapter.publish(channel, '{"type":"voice_presence.v1","participants":"invalid"}')
    await asyncio.sleep(0.01)
    assert channel in a.rooms and not a.rooms[channel].listener.done()


@pytest.mark.parametrize("operation", ["prepare_subscription", "publish"])
async def test_logout_during_broker_await_cannot_confirm_join(setup, monkeypatch, operation):
    first, a, _, _, _, alice, user, session, _, _, server, channel = setup
    entered, release = asyncio.Event(), asyncio.Event()
    original = getattr(a.adapter, operation)

    async def delayed(*args, **kwargs):
        result = await original(*args, **kwargs)
        entered.set()
        await release.wait()
        return result

    monkeypatch.setattr(a.adapter, operation, delayed)
    joining = asyncio.create_task(a.join(alice, join_command(server, channel)))
    await entered.wait()
    revoking = asyncio.create_task(first.handle_session_revocation(user, session))
    await asyncio.sleep(0)
    release.set()
    with pytest.raises(VoiceError, match="voice_forbidden"):
        await joining
    await revoking
    assert not a.participants and not a.rooms and alice.closed
    assert not any(e["type"] == "voice_joined" for e in alice.events)


async def test_listener_can_join_signal_and_stay_but_cannot_unmute(setup):
    from app.modules.realtime.voice_schemas import VoiceSetMicrophone

    first, a, _, b, access, alice, user, _, bob, _, server, channel = setup
    access.speak_denied.add((user, channel))
    sender, target = await enter_pair(setup)
    assert sender.public.can_speak is False and sender.public.muted is True
    await a.signal(alice, signal(sender, target))
    await a.maintain()
    assert alice in a.participants and bob in b.participants
    with pytest.raises(VoiceError, match="invalid_voice_command"):
        await a.set_microphone(
            alice,
            VoiceSetMicrophone(
                type="voice_set_microphone",
                request_id=uuid4(),
                participant_id=sender.public.participant_id,
                muted=False,
            ),
        )
    assert alice in a.participants and not alice.closed
    access.speak_denied.clear()
    await first.handle_permissions_changed(user, server)
    assert sender.public.can_speak and sender.public.muted
    await a.set_microphone(
        alice,
        VoiceSetMicrophone(
            type="voice_set_microphone",
            request_id=uuid4(),
            participant_id=sender.public.participant_id,
            muted=False,
        ),
    )
    assert not sender.public.muted
    access.speak_denied.add((user, channel))
    await first.handle_permissions_changed(user, server)
    assert sender.public.muted and not sender.public.can_speak
    assert alice in a.participants
    access.moderation_denied.add((user, channel))
    await first.handle_permissions_changed(user, server)
    assert alice not in a.participants and not alice.closed


async def test_legacy_clients_keep_strict_speak_admission_and_eviction(setup):
    _, a, _, _, access, alice, user, _, _, _, server, channel = setup
    command = join_command(server, channel).model_copy(update={"supports_listen_only": False})
    access.speak_denied.add((user, channel))
    with pytest.raises(VoiceError, match="voice_forbidden"):
        await a.join(alice, command)
    access.speak_denied.clear()
    await a.join(alice, command)
    access.speak_denied.add((user, channel))
    await a.revalidate_user(user, server)
    assert alice not in a.participants and not alice.closed


async def test_server_rule_notice_withdraws_voice_without_ending_login(setup):
    first, a, _, b, access, alice, user, _, bob, _, server, channel = setup
    await a.join(alice, join_command(server, channel))
    await b.join(bob, join_command(server, channel))
    other_socket, _, _ = connect(first)
    await a.join(other_socket, join_command(uuid4(), uuid4()))
    access.denied.add((user, channel))
    await first.handle_navigation_changed(server, 2)
    assert alice not in a.participants
    assert other_socket in a.participants and bob in b.participants
    assert first.identity_for(alice) is not None and not alice.closed
    access.denied.clear()
    await first.handle_navigation_changed(server, 1)
    assert alice not in a.participants  # A delayed hint never automatically rejoins.


async def test_signals_within_the_grant_do_not_ask_servers(setup):
    """An ICE burst reuses the join decision instead of querying Servers per frame."""
    _, a, _, b, access, alice, _, _, bob, _, _, _ = setup
    sender, target = await enter_pair(setup)
    access.calls = 0
    for _ in range(20):
        await a.signal(alice, signal(sender, target))
    await eventually(lambda: sum(e["type"] == "voice_signal" for e in bob.events) == 20)
    # The receiving process has no local grant for a remote sender: one check per signal.
    assert access.calls == 20
    assert alice in a.participants and bob in b.participants


async def test_local_fences_still_stop_signals_inside_the_grant(setup):
    first, a, _, _, access, alice, _, _, _, _, server, _ = setup
    sender, target = await enter_pair(setup)
    await first.handle_server_access_changed(server, suspended=True, access_version=1)
    assert alice not in a.participants
    with pytest.raises(VoiceError, match="voice_stale_participant"):
        await a.signal(alice, signal(sender, target))


async def test_servers_outage_rejects_the_signal_but_keeps_the_sender(setup):
    """An outage is not a revocation: no eviction and no forced mute."""
    _, a, _, b, access, alice, _, _, bob, _, _, channel = setup
    sender, target = await enter_pair(setup)
    expire_grants(a, b)
    access.outage = True
    with pytest.raises(ChannelAccessUnavailable):
        await a.signal(alice, signal(sender, target))
    assert alice in a.participants and bob in b.participants
    assert sender.public.can_speak and not sender.public.muted
    assert not any(e["type"] == "voice_left" for e in alice.events + bob.events)
    access.outage = False
    await a.signal(alice, signal(sender, target))
    await eventually(lambda: any(e["type"] == "voice_signal" for e in bob.events))
    assert len(b._roster(channel)) == 2


async def test_servers_outage_on_the_receiver_drops_only_the_signal(setup):
    _, a, _, b, access, alice, _, _, bob, _, _, _ = setup
    sender, target = await enter_pair(setup)
    expire_grants(b)

    async def flaky_receiver(user_id, channel_id, server_id):
        if user_id == target.public.user_id:
            raise ChannelAccessUnavailable("Servers is unavailable")
        return True

    access.can_connect_voice = flaky_receiver
    await a.signal(alice, signal(sender, target))
    await asyncio.sleep(0.05)
    assert bob in b.participants and target.public.can_speak
    assert not any(e["type"] in ("voice_signal", "voice_left") for e in bob.events)


async def test_permission_event_during_outage_keeps_participant_until_a_decision(setup):
    _, a, _, _, access, alice, user, _, _, _, server, channel = setup
    await a.join(alice, join_command(server, channel))
    access.outage = True
    await a.revalidate_user(user, server)
    assert alice in a.participants
    assert a.participants[alice].signal_grant_until == 0.0
    access.outage = False
    access.moderation_denied.add((user, channel))
    await a.revalidate_user(user, server)
    assert alice not in a.participants


async def test_join_during_outage_is_unavailable_and_leaves_no_room(setup):
    _, a, _, _, access, alice, _, _, _, _, server, channel = setup
    access.outage = True
    with pytest.raises(ChannelAccessUnavailable):
        await a.join(alice, join_command(server, channel))
    assert not a.rooms and not a.participants


async def test_speak_outage_while_entering_releases_the_room(setup):
    _, a, _, _, access, alice, _, _, _, _, server, channel = setup

    async def unavailable(*_args):
        raise ChannelAccessUnavailable("Servers is unavailable")

    access.can_speak = unavailable
    with pytest.raises(VoiceError, match="voice_unavailable"):
        await a.join(alice, join_command(server, channel))
    assert not a.rooms and not a.participants


async def test_router_reports_outage_as_voice_unavailable(setup):
    from app.modules.realtime.router import _handle_voice

    first, a, _, _, access, alice, _, _, _, _, _, _ = setup
    sender, target = await enter_pair(setup)
    expire_grants(a)
    access.outage = True
    command = signal(sender, target)
    await _handle_voice(alice, command.model_dump(mode="json"), first)
    assert alice.events[-1] == {
        "type": "error",
        "code": "voice_unavailable",
        "message": "Voice command rejected",
        "request_id": str(command.request_id),
    }
    assert alice in a.participants


async def test_single_process_signal_burst_never_asks_servers(setup):
    """With both peers on one instance, as on Render, a negotiation costs no Servers calls."""
    first, a, _, _, access, alice, _, _, _, _, server, channel = setup
    carol, _, _ = connect(first)
    await a.join(alice, join_command(server, channel))
    await a.join(carol, join_command(server, channel))
    sender, target = a.participants[alice], a.participants[carol]
    access.calls = 0
    for _ in range(20):
        await a.signal(alice, signal(sender, target))
    await eventually(lambda: sum(e["type"] == "voice_signal" for e in carol.events) == 20)
    assert access.calls == 0
    expire_grants(a)
    await a.signal(alice, signal(sender, target))
    await eventually(lambda: sum(e["type"] == "voice_signal" for e in carol.events) == 21)
    assert access.calls > 0 and sender.signal_grant_until > 0
