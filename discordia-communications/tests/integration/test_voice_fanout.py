"""Prove voice discovery and directed negotiation across real RabbitMQ connections."""

import asyncio
import os
from uuid import uuid4

import pytest

from app.integrations.fanout import RabbitMQFanoutAdapter
from app.modules.realtime.voice_schemas import IceSignal
from tests.integration.test_realtime_fanout import _settings
from tests.test_voice import Access, connect, eventually, join_command, process, signal
from tests.test_voice_microphone import microphone
from tests.test_voice_observers import ObserverAccess, rosters, unwatch_command, watch_command

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        os.getenv("RUN_RABBITMQ_INTEGRATION_TESTS") != "1", reason="requires isolated RabbitMQ"
    ),
]


async def test_voice_discovery_switch_and_signals_across_broker():
    settings = _settings()
    access = Access()
    first, a = process(RabbitMQFanoutAdapter(settings, topic_prefix="voice"), access)
    second, b = process(RabbitMQFanoutAdapter(settings, topic_prefix="voice"), access)
    alice, user, session = connect(first)
    bob, _, _ = connect(second)
    server, channel = uuid4(), uuid4()
    await a.start()
    await b.start()
    try:
        await a.join(alice, join_command(server, channel))
        await b.join(bob, join_command(server, channel))
        await eventually(lambda: len(a._roster(channel)) == len(b._roster(channel)) == 2)
        offer = signal(a.participants[alice], b.participants[bob])
        await a.signal(alice, offer)
        await eventually(lambda: any(e["type"] == "voice_signal" for e in bob.events))
        answer = signal(b.participants[bob], a.participants[alice])
        answer.signal.type = "answer"
        await b.signal(bob, answer)
        await eventually(lambda: any(e["type"] == "voice_signal" for e in alice.events))
        ice = signal(a.participants[alice], b.participants[bob])
        ice.signal = IceSignal(type="ice", candidate="candidate:local-test", sdp_mid="0")
        await a.signal(alice, ice)
        await eventually(lambda: len([e for e in bob.events if e["type"] == "voice_signal"]) == 2)
        await a.join(alice, join_command(server, uuid4()))
        await eventually(lambda: len(b._roster(channel)) == 1)
        await first.handle_session_revocation(user, session)
        assert not a.participants and alice.closed
        # Text uses the same exchange but its routing keys never enter the voice room.
        text = RabbitMQFanoutAdapter(settings)
        await text.publish(channel, '{"type":"message_created"}')
        await asyncio.sleep(0.05)
        assert channel in b.rooms and bob in b.participants
        await text.close()
    finally:
        await first.close()
        await second.close()


async def test_observer_on_one_broker_connection_sees_other_instance_and_final_empty():
    settings, access = _settings(), ObserverAccess()
    first, a = process(RabbitMQFanoutAdapter(settings, topic_prefix="voice"), access)
    second, b = process(RabbitMQFanoutAdapter(settings, topic_prefix="voice"), access)
    observer, user, session = connect(first)
    participant, _, _ = connect(second)
    server, channel, destination = uuid4(), uuid4(), uuid4()
    access.denied.add((user, channel))
    await a.start()
    await b.start()
    try:
        await a.watch(observer, watch_command(server, channel))
        await a.watch(observer, watch_command(server, destination))
        assert not a.participants
        await b.join(participant, join_command(server, channel))
        await eventually(lambda: bool(rosters(observer, channel)[-1]["participants"]))
        await b.join(participant, join_command(server, destination))
        await eventually(lambda: bool(rosters(observer, destination)[-1]["participants"]))
        assert rosters(observer, channel)[-1]["participants"] == []
        await second.disconnect(participant)
        await eventually(lambda: rosters(observer, destination)[-1]["participants"] == [])
        await a.unwatch(observer, unwatch_command(server, destination))
        await first.handle_session_revocation(user, session)
        assert not a.rooms and observer.closed
    finally:
        await first.close()
        await second.close()


@pytest.mark.parametrize("deafened", [False, True])
async def test_microphone_state_late_join_and_reconnect_across_real_broker(deafened):
    settings, access = _settings(), ObserverAccess()
    first, a = process(RabbitMQFanoutAdapter(settings, topic_prefix="voice"), access)
    second, b = process(RabbitMQFanoutAdapter(settings, topic_prefix="voice"), access)
    alice, _, _ = connect(first)
    bob, _, _ = connect(second)
    observer, _, _ = connect(second)
    server, channel = uuid4(), uuid4()
    await a.start()
    await b.start()
    try:
        await a.join(alice, join_command(server, channel))
        sender = a.participants[alice]
        await a.set_microphone(alice, microphone(sender, True, deafened))
        await b.join(bob, join_command(server, channel))
        await b.watch(observer, watch_command(server, channel))
        await eventually(lambda: sender.public.participant_id in b._roster(channel))
        assert b._roster(channel)[sender.public.participant_id].muted
        assert b._roster(channel)[sender.public.participant_id].deafened is deafened
        await eventually(
            lambda: any(
                p["muted"] and p["deafened"] is deafened
                for p in rosters(observer, channel)[-1]["participants"]
            )
        )
        await a.set_microphone(alice, microphone(sender, False))
        await eventually(lambda: not b._roster(channel)[sender.public.participant_id].muted)
        await eventually(
            lambda: all(not p["muted"] for p in rosters(observer, channel)[-1]["participants"])
        )
        await first.disconnect(alice)
        replacement, _, _ = connect(first)
        await a.join(
            replacement,
            join_command(server, channel).model_copy(update={"muted": True, "deafened": deafened}),
        )
        current = a.participants[replacement]
        await eventually(lambda: current.public.participant_id in b._roster(channel))
        await eventually(lambda: sender.public.participant_id not in b._roster(channel))
        assert b._roster(channel)[current.public.participant_id].muted
        assert b._roster(channel)[current.public.participant_id].deafened is deafened
        assert current.public.participant_id != sender.public.participant_id
    finally:
        await first.close()
        await second.close()
