"""Focused tests for the RabbitMQ realtime fan-out adapter boundary."""

from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from app.core.config import RabbitMQSettings
from app.integrations.fanout import RabbitMQFanoutAdapter
from app.modules.realtime.adapter import FanoutPublishError


@pytest.fixture
def rabbitmq_settings() -> RabbitMQSettings:
    """Return non-secret test-only broker settings."""
    return RabbitMQSettings(
        host="rabbitmq.test",
        user="fanout-test",
        password="fanout-test-password",
        tls=True,
    )


@pytest.mark.asyncio
async def test_publish_uses_transient_message_and_channel_routing_key(
    monkeypatch: pytest.MonkeyPatch,
    rabbitmq_settings: RabbitMQSettings,
) -> None:
    """Verify live delivery is non-persistent and isolated by channel identifier."""
    exchange = AsyncMock()
    channel = AsyncMock()
    channel.is_closed = False
    channel.declare_exchange.return_value = exchange
    connection = AsyncMock()
    connection.is_closed = False
    connection.channel.return_value = channel
    connect = AsyncMock(return_value=connection)
    monkeypatch.setattr("aio_pika.connect_robust", connect)

    adapter = RabbitMQFanoutAdapter(rabbitmq_settings)
    channel_id = uuid4()
    await adapter.publish(channel_id, '{"type":"message_created"}')

    published_message = exchange.publish.await_args.args[0]
    assert published_message.body == b'{"type":"message_created"}'
    assert published_message.delivery_mode.value == 1
    assert exchange.publish.await_args.kwargs["routing_key"] == f"channel.{channel_id}"
    assert exchange.publish.await_args.kwargs["timeout"] == 2.0
    assert connect.await_args.kwargs["ssl"] is True

    await adapter.close()
    channel.close.assert_awaited_once()
    connection.close.assert_awaited_once()


@pytest.mark.asyncio
async def test_publish_translates_broker_failure_to_live_delivery_error(
    monkeypatch: pytest.MonkeyPatch,
    rabbitmq_settings: RabbitMQSettings,
) -> None:
    """Keep broker details behind the adapter's safe persistence-aware error."""
    monkeypatch.setattr(
        "aio_pika.connect_robust",
        AsyncMock(side_effect=OSError("broker unavailable")),
    )
    adapter = RabbitMQFanoutAdapter(rabbitmq_settings)

    with pytest.raises(FanoutPublishError, match="live channel delivery is unavailable"):
        await adapter.publish(uuid4(), "{}")
