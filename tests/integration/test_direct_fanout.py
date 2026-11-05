"""Verify personal DM namespaces copy across two real RabbitMQ connections."""

import asyncio
import os
from datetime import UTC, datetime

import pytest

from app.integrations.fanout import RabbitMQFanoutAdapter
from app.modules.messages.direct_schemas import DirectEvent
from tests.integration.test_realtime_fanout import _settings
from tests.test_direct_messages import message, setup_direct, wait_frames

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        os.getenv("RUN_RABBITMQ_INTEGRATION_TESTS") != "1", reason="requires isolated RabbitMQ"
    ),
]


async def test_personal_events_reach_sessions_in_both_instances_and_mutations_keep_revision():
    saved = message()
    settings = _settings()
    adapter_a = RabbitMQFanoutAdapter(settings, topic_prefix="dm.user")
    adapter_b = RabbitMQFanoutAdapter(settings, topic_prefix="dm.user")
    manager_a, direct_a, sockets_a = await setup_direct(saved, adapter_a)
    manager_b, direct_b, sockets_b = await setup_direct(saved, adapter_b)
    try:
        await direct_a._publish(
            sockets_a[0], manager_a.identity_for(sockets_a[0]), saved, "dm.message_ack.v1"
        )
        await asyncio.gather(
            wait_frames(sockets_a[1], 2), wait_frames(sockets_b[1], 2), wait_frames(sockets_b[2], 2)
        )
        updated = saved.model_copy(
            update={"content": "Edited", "revision": 2, "edited_at": datetime.now(UTC)}
        )
        payload = DirectEvent(type="dm.message_updated.v1", message=updated).model_dump_json()
        await adapter_a.publish(saved.recipient_id, payload)
        await wait_frames(sockets_b[1], 3)
        assert sockets_b[1].frames[-1]["message"]["revision"] == 2
        assert sockets_a[1].frames[1] == sockets_b[1].frames[1]
    finally:
        await manager_a.close()
        await manager_b.close()
    assert not adapter_a._subscriptions and not adapter_b._subscriptions
