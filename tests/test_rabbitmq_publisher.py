from datetime import UTC, datetime
from uuid import UUID

import aio_pika
import pytest

from app.core.config import RabbitMqSettings
from app.integrations.rabbitmq import EVENTS_EXCHANGE, RabbitMqRecoveryEventPublisher
from app.modules.identity.recovery.publisher import SerializedRecoveryEvent


class StubExchange:
    def __init__(self, failure=None) -> None:
        self.failure = failure
        self.calls = []

    async def publish(self, message, **kwargs):
        self.calls.append((message, kwargs))
        if self.failure is not None:
            raise self.failure
        return True


class StubChannel:
    def __init__(self, exchange) -> None:
        self.exchange = exchange
        self.is_closed = False
        self.exchange_requests = []

    async def get_exchange(self, name, *, ensure=True):
        self.exchange_requests.append((name, ensure))
        return self.exchange

    async def close(self):
        self.is_closed = True


class StubConnection:
    def __init__(self, channel) -> None:
        self.stub_channel = channel
        self.is_closed = False
        self.channel_options = []

    async def channel(self, **kwargs):
        self.channel_options.append(kwargs)
        return self.stub_channel

    async def close(self):
        self.is_closed = True


def event() -> SerializedRecoveryEvent:
    return SerializedRecoveryEvent(
        event_id=UUID("00000000-0000-4000-8000-000000000201"),
        event_type="users.password_recovery_requested.v1",
        occurred_at=datetime(2026, 9, 17, 12, 0, tzinfo=UTC),
        body=b'{"protected":"event"}',
    )


def settings() -> RabbitMqSettings:
    return RabbitMqSettings(
        host="rabbitmq",
        user="users",
        password="not-a-real-secret",
        publish_timeout_seconds=3,
    )


@pytest.mark.asyncio
async def test_publishes_persistent_mandatory_event_with_confirmations(monkeypatch) -> None:
    exchange = StubExchange()
    channel = StubChannel(exchange)
    connection = StubConnection(channel)
    connect_calls = []

    async def connect(**kwargs):
        connect_calls.append(kwargs)
        return connection

    monkeypatch.setattr("app.integrations.rabbitmq.aio_pika.connect", connect)
    publisher = RabbitMqRecoveryEventPublisher(settings())

    await publisher.publish(event())

    assert connect_calls[0]["host"] == "rabbitmq"
    assert connect_calls[0]["password"] == "not-a-real-secret"
    assert channel.exchange_requests == [(EVENTS_EXCHANGE, True)]
    assert connection.channel_options == [{"publisher_confirms": True, "on_return_raises": True}]
    message, options = exchange.calls[0]
    assert message.body == event().body
    assert message.delivery_mode == aio_pika.DeliveryMode.PERSISTENT
    assert message.message_id == str(event().event_id)
    assert options == {
        "routing_key": event().event_type,
        "mandatory": True,
        "timeout": 3.0,
    }


@pytest.mark.asyncio
async def test_publish_failure_discards_connection_before_retry(monkeypatch) -> None:
    exchange = StubExchange(ConnectionError("lost confirmation"))
    channel = StubChannel(exchange)
    connection = StubConnection(channel)

    async def connect(**kwargs):
        return connection

    monkeypatch.setattr("app.integrations.rabbitmq.aio_pika.connect", connect)
    publisher = RabbitMqRecoveryEventPublisher(settings())

    with pytest.raises(ConnectionError):
        await publisher.publish(event())

    assert channel.is_closed is True
    assert connection.is_closed is True
