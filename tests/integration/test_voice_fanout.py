"""Prove voice discovery and directed negotiation across real RabbitMQ connections."""

import asyncio
import os
from uuid import uuid4

import pytest

from app.integrations.fanout import RabbitMQFanoutAdapter
from app.modules.realtime.voice_schemas import IceSignal
from tests.integration.test_realtime_fanout import _settings
from tests.test_voice import Access, connect, eventually, join_command, process, signal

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
