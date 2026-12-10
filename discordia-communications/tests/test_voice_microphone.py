"""Verify microphone declarations preserve socket ownership and room lifecycle."""

import asyncio
from uuid import uuid4

import pytest
from fastapi import WebSocketDisconnect

from app.modules.realtime.adapter import FanoutPublishError, MemoryFanoutAdapter
from app.modules.realtime.voice import VoiceError
from app.modules.realtime.voice_schemas import RoutedSignal, VoiceSetMicrophone
from tests.test_voice import connect, enter_pair, eventually, join_command, process, signal
from tests.test_voice import setup as setup
from tests.test_voice_observers import ObserverAccess, rosters, watch_command


def microphone(participant, muted, deafened=False):
    return VoiceSetMicrophone(
        type="voice_set_microphone",
        request_id=uuid4(),
        participant_id=participant.public.participant_id,
        muted=muted,
        deafened=deafened,
    )


async def test_state_retries_and_unmute_preserve_connections_and_peer_state(setup):
    first, a, _, b, _, alice, user, session, bob, _, _, channel = setup
    sender, peer = await enter_pair(setup)
    command = microphone(sender, True)
    for _ in range(2):
        await a.set_microphone(alice, command)
        await eventually(lambda: b._roster(channel)[sender.public.participant_id].muted)
        assert sender.public.muted and not peer.public.muted
        assert a.participants[alice] is sender and b.participants[bob] is peer
        assert first.identity_for(alice) == (user, session)
        assert not alice.closed and not bob.closed
    acks = [e for e in alice.events if e["type"] == "voice_microphone_set"]
    assert len(acks) == 2 and all(e["request_id"] == str(command.request_id) for e in acks)
    await a.set_microphone(alice, microphone(sender, False))
    await eventually(lambda: not b._roster(channel)[sender.public.participant_id].muted)
    assert not sender.public.muted


async def test_forged_missing_and_old_participants_cannot_change_state(setup):
    _, a, _, _, _, alice, _, _, _, _, server, channel = setup
    sender, peer = await enter_pair(setup)
    for participant_id in [peer.public.participant_id, uuid4()]:
        forged = microphone(sender, True).model_copy(update={"participant_id": participant_id})
        with pytest.raises(VoiceError, match="voice_stale_participant"):
            await a.set_microphone(alice, forged)
    assert not sender.public.muted and not peer.public.muted
    old = microphone(sender, True)
    await a.disconnect(alice)
    with pytest.raises(VoiceError, match="voice_stale_participant"):
        await a.set_microphone(alice, old)
    await a.join(alice, join_command(server, channel))
    with pytest.raises(VoiceError, match="voice_stale_participant"):
        await a.set_microphone(alice, old)
    assert not a.participants[alice].public.muted


async def test_join_state_late_discovery_repeat_join_and_reconnect(setup):
    first, a, _, b, _, alice, user, session, bob, _, server, channel = setup
    await a.join(alice, join_command(server, channel).model_copy(update={"muted": True}))
    sender = a.participants[alice]
    assert alice.events[0]["participant"]["muted"] is True
    await b.join(bob, join_command(server, channel))
    await eventually(lambda: sender.public.participant_id in b._roster(channel))
    assert b._roster(channel)[sender.public.participant_id].muted
    await a.join(alice, join_command(server, channel))
    assert a.participants[alice] is sender and sender.public.muted
    await a.disconnect(alice)
    first.forget_identity(alice)
    replacement, _, _ = connect(first)
    first.forget_identity(replacement)
    first.connect(replacement, user, session)
    await a.join(replacement, join_command(server, channel).model_copy(update={"muted": True}))
    current = a.participants[replacement]
    assert current.public.participant_id != sender.public.participant_id and current.public.muted
    await eventually(lambda: sender.public.participant_id not in b._roster(channel))
    await eventually(lambda: current.public.participant_id in b._roster(channel))
    assert b._roster(channel)[current.public.participant_id].muted
    with pytest.raises(VoiceError, match="voice_stale_participant"):
        await a.set_microphone(replacement, microphone(sender, False))


async def test_same_account_tabs_keep_independent_microphones(setup):
    first, a, _, _, _, alice, user, session, _, _, server, channel = setup
    await a.join(alice, join_command(server, channel))
    tab, _, _ = connect(first)
    first.forget_identity(tab)
    first.connect(tab, user, session)
    await a.join(tab, join_command(server, channel))
    await a.set_microphone(alice, microphone(a.participants[alice], True))
    assert a.participants[alice].public.muted and not a.participants[tab].public.muted
    with pytest.raises(VoiceError, match="voice_stale_participant"):
        await a.set_microphone(tab, microphone(a.participants[alice], False))


async def test_lost_access_cannot_acknowledge(setup):
    first, a, _, _, access, alice, user, _, _, _, _, channel = setup
    sender, _ = await enter_pair(setup)
    access.denied.add((user, channel))
    with pytest.raises(VoiceError, match="voice_forbidden"):
        await a.set_microphone(alice, microphone(sender, True))
    assert alice not in a.participants
    assert not any(e["type"] == "voice_microphone_set" for e in alice.events)


async def test_logout_during_authorization_fences_microphone(setup, monkeypatch):
    first, a, _, _, access, alice, _, _, _, _, _, _ = setup
    sender, _ = await enter_pair(setup)

    async def logout(*_):
        first._revoked_sockets.add(alice)
        return True

    monkeypatch.setattr(access, "can_connect_voice", logout)
    with pytest.raises(VoiceError, match="voice_forbidden"):
        await a.set_microphone(alice, microphone(sender, True))
    assert not sender.public.muted and alice not in a.participants


async def test_logout_during_publish_prevents_success_ack(setup, monkeypatch):
    first, a, _, _, _, alice, _, _, _, _, _, _ = setup
    sender, _ = await enter_pair(setup)
    publish = a.adapter.publish

    async def logout(channel, payload):
        first._revoked_sockets.add(alice)
        await publish(channel, payload)

    monkeypatch.setattr(a.adapter, "publish", logout)
    with pytest.raises(VoiceError, match="voice_forbidden"):
        await a.set_microphone(alice, microphone(sender, True))
    assert alice not in a.participants
    assert not any(e["type"] == "voice_microphone_set" for e in alice.events)


async def test_broker_failure_withdraws_room_without_success_ack(setup, monkeypatch):
    _, a, _, _, _, alice, _, _, _, _, _, _ = setup
    sender, _ = await enter_pair(setup)

    async def fail(*_):
        raise FanoutPublishError("isolated failure")

    monkeypatch.setattr(a.adapter, "publish", fail)
    with pytest.raises(VoiceError, match="voice_unavailable"):
        await a.set_microphone(alice, microphone(sender, True))
    assert alice not in a.participants
    assert not any(e["type"] == "voice_microphone_set" for e in alice.events)
    assert any(e["type"] == "voice_left" and e["reason"] == "unavailable" for e in alice.events)


async def test_old_snapshot_cannot_restore_previous_microphone_state(setup):
    _, a, _, b, _, alice, _, _, _, _, _, channel = setup
    sender, _ = await enter_pair(setup)
    old = b.rooms[channel].remote[a.instance_id].snapshot
    await a.set_microphone(alice, microphone(sender, True))
    await eventually(lambda: b._roster(channel)[sender.public.participant_id].muted)
    await b._receive_presence(b.rooms[channel], old)
    assert b._roster(channel)[sender.public.participant_id].muted


async def test_microphone_change_does_not_invalidate_inflight_negotiation(setup):
    _, a, _, b, _, alice, _, _, bob, _, server, channel = setup
    sender, target = await enter_pair(setup)
    pending = RoutedSignal(
        instance_id=a.instance_id,
        server_id=server,
        channel_id=channel,
        sender=sender.public,
        command=signal(sender, target),
    )
    await a.set_microphone(alice, microphone(sender, True))
    await eventually(lambda: b._roster(channel)[sender.public.participant_id].muted)
    await b._receive_signal(b.rooms[channel], pending)
    assert any(e["type"] == "voice_signal" for e in bob.events)


@pytest.mark.parametrize("field", ["participant_id", "user_id"])
async def test_signal_sender_identity_must_still_match_roster(setup, field):
    _, a, _, b, _, _, _, _, bob, _, server, channel = setup
    sender, target = await enter_pair(setup)
    pending = RoutedSignal(
        instance_id=a.instance_id,
        server_id=server,
        channel_id=channel,
        sender=sender.public.model_copy(update={field: uuid4()}),
        command=signal(sender, target),
    )
    await b._receive_signal(b.rooms[channel], pending)
    assert not any(e["type"] == "voice_signal" for e in bob.events)


@pytest.mark.parametrize("failure", ["disconnect", "timeout"])
async def test_sender_ack_failure_preserves_local_peers_observers_and_remote_presence(
    failure, monkeypatch
):
    bus, access = MemoryFanoutAdapter(), ObserverAccess()
    first, a = process(bus, access)
    second, b = process(bus, access)
    alice, _, _ = connect(first)
    bob, bob_user, bob_session = connect(first)
    observer, observer_user, observer_session = connect(first)
    remote, _, _ = connect(second)
    server, channel = uuid4(), uuid4()
    try:
        for socket in [alice, bob]:
            await a.join(socket, join_command(server, channel))
        await a.watch(observer, watch_command(server, channel))
        await b.join(remote, join_command(server, channel))
        await eventually(lambda: len(b._roster(channel)) == 3)
        sender, peer = a.participants[alice], a.participants[bob]
        remote_peer = b.participants[remote]
        original_send = alice.send_json

        async def fail_ack(event):
            if event["type"] == "voice_microphone_set":
                if failure == "disconnect":
                    raise WebSocketDisconnect(code=1006)
                await asyncio.Event().wait()
            await original_send(event)

        monkeypatch.setattr(alice, "send_json", fail_ack)
        monkeypatch.setattr("app.modules.realtime.voice.SOCKET_WRITE_SECONDS", 0.01)
        with pytest.raises(WebSocketDisconnect):
            await a.set_microphone(alice, microphone(sender, True))
        assert alice not in a.participants
        assert a.participants[bob] is peer and not peer.public.muted
        assert observer in a.rooms[channel].observers
        assert first.identity_for(bob) == (bob_user, bob_session)
        assert first.identity_for(observer) == (observer_user, observer_session)
        assert not bob.closed and not observer.closed
        assert not any(
            e["type"] in ["voice_left", "voice_unwatched"] for e in bob.events + observer.events
        )
        await eventually(lambda: sender.public.participant_id not in b._roster(channel))
        assert set(b._roster(channel)) == {
            peer.public.participant_id,
            remote_peer.public.participant_id,
        }
        assert rosters(observer, channel)[-1]["participants"] == [
            p.model_dump(mode="json")
            for p in sorted([peer.public, remote_peer.public], key=lambda p: p.participant_id)
        ]
        await a.signal(bob, signal(peer, remote_peer))
        await eventually(lambda: any(e["type"] == "voice_signal" for e in remote.events))
    finally:
        await first.close()
        await second.close()
