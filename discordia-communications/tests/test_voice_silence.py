"""Exercise combined capture/playback declarations, including old mute-only clients."""

from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.modules.realtime.voice import VoiceError
from app.modules.realtime.voice_schemas import Participant, VoiceCommand, VoiceSetMicrophone
from tests.test_voice import connect, enter_pair, eventually, join_command
from tests.test_voice import setup as setup


def silence(participant, muted=True, deafened=True):
    return VoiceSetMicrophone(
        type="voice_set_microphone",
        request_id=uuid4(),
        participant_id=participant.public.participant_id,
        muted=muted,
        deafened=deafened,
    )


@pytest.mark.parametrize("value", ["true", "false", 0, 1, None, [], {}])
@pytest.mark.parametrize("kind", ["voice_join", "voice_set_microphone", "participant"])
def test_strict_deafened_at_client_and_broker_boundaries(value, kind):
    if kind == "participant":
        with pytest.raises(ValidationError):
            Participant(participant_id=uuid4(), user_id=uuid4(), muted=True, deafened=value)
        return
    fields = (
        {"server_id": uuid4(), "channel_id": uuid4()}
        if kind == "voice_join"
        else {
            "participant_id": uuid4(),
        }
    )
    with pytest.raises(ValidationError):
        VoiceCommand.validate_python(
            dict(type=kind, request_id=uuid4(), muted=True, deafened=value, **fields)
        )


@pytest.mark.parametrize("muted", [False, None])
def test_inconsistent_pair_is_rejected_in_join_update_and_broker(muted):
    state = {"deafened": True} | ({"muted": muted} if muted is not None else {})
    for kind, fields in [
        ("voice_join", {"server_id": uuid4(), "channel_id": uuid4()}),
        ("voice_set_microphone", {"participant_id": uuid4()}),
    ]:
        with pytest.raises(ValidationError):
            VoiceCommand.validate_python(dict(type=kind, request_id=uuid4(), **fields, **state))
    with pytest.raises(ValidationError):
        Participant(participant_id=uuid4(), user_id=uuid4(), **state)


async def test_combined_updates_retries_legacy_unmute_and_old_snapshots(setup):
    _, a, _, b, _, alice, _, _, _, _, _, channel = setup
    sender, peer = await enter_pair(setup)
    old = b.rooms[channel].remote[a.instance_id].snapshot
    command = silence(sender)
    for _ in range(2):
        await a.set_microphone(alice, command)
        await eventually(lambda: b._roster(channel)[sender.public.participant_id].deafened)
        ack = next(e for e in reversed(alice.events) if e["type"] == "voice_microphone_set")
        assert ack["request_id"] == str(command.request_id)
        assert ack["participant"]["muted"] and ack["participant"]["deafened"]
        assert not peer.public.muted and not peer.public.deafened
    await b._receive_presence(b.rooms[channel], old)
    assert b._roster(channel)[sender.public.participant_id].deafened
    await a.set_microphone(alice, silence(sender, True, False))
    await eventually(lambda: not b._roster(channel)[sender.public.participant_id].deafened)
    assert sender.public.muted
    await a.set_microphone(alice, silence(sender))
    # A legacy command omits deafened; its absolute state means false, including unmute.
    await a.set_microphone(
        alice,
        VoiceSetMicrophone(
            type="voice_set_microphone",
            request_id=uuid4(),
            participant_id=sender.public.participant_id,
            muted=False,
        ),
    )
    await eventually(lambda: not b._roster(channel)[sender.public.participant_id].muted)
    assert not sender.public.deafened


async def test_listener_can_deafen_without_acquiring_speak_permission(setup):
    _, a, _, _, access, alice, user, _, _, _, server, channel = setup
    access.speak_denied.add((user, channel))
    await a.join(alice, join_command(server, channel))
    participant = a.participants[alice]
    await a.set_microphone(alice, silence(participant))
    assert participant.public.deafened and not participant.public.can_speak
    await a.set_microphone(alice, silence(participant, True, False))
    assert participant.public.muted and not participant.public.deafened
    with pytest.raises(VoiceError, match="invalid_voice_command"):
        await a.set_microphone(alice, silence(participant, False, False))
    assert a.participants[alice] is participant


async def test_initial_state_repeat_join_and_new_participation_are_distinct(setup):
    first, a, _, _, _, alice, user, session, _, _, server, channel = setup
    await a.join(
        alice, join_command(server, channel).model_copy(update={"muted": True, "deafened": True})
    )
    original = a.participants[alice]
    await a.join(alice, join_command(server, channel))
    assert a.participants[alice] is original and original.public.deafened
    other, _, _ = connect(first)
    first.forget_identity(other)
    first.connect(other, user, session)
    await a.join(other, join_command(server, channel))
    with pytest.raises(VoiceError, match="voice_stale_participant"):
        await a.set_microphone(other, silence(original))
    assert not a.participants[other].public.deafened
    await a.disconnect(alice)
    await a.join(alice, join_command(server, channel))
    assert not a.participants[alice].public.deafened
    with pytest.raises(VoiceError, match="voice_stale_participant"):
        await a.set_microphone(alice, silence(original))
