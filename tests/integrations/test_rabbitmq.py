"""Verify how the community transport correlates and reports inbound deliveries."""

import logging
from unittest.mock import AsyncMock, Mock

import pytest

from app.core.config import RabbitMqSettings
from app.core.request_context import current_request_id
from app.integrations import rabbitmq
from app.integrations.rabbitmq import RabbitMqCommunityTransport


def delivery(correlation_id: str | None) -> Mock:
    message = Mock()
    message.routing_key = "communications.channel.history-deleted.v1"
    message.body = b'{"content": "private message body"}'
    message.message_id = "event-0001"
    message.correlation_id = correlation_id
    message.ack, message.nack, message.reject = AsyncMock(), AsyncMock(), AsyncMock()
    return message


def transport(handler: Mock) -> RabbitMqCommunityTransport:
    return RabbitMqCommunityTransport(
        RabbitMqSettings(host="test-only", user="test-only", password="test-only"), handler
    )


@pytest.mark.parametrize(
    ("correlation_id", "bound"),
    [("kong-request-0006", "kong-request-0006"), (None, None), ("bad id!", None)],
)
async def test_delivery_binds_a_sane_correlation_id_only_while_it_is_handled(
    correlation_id: str | None, bound: str | None
) -> None:
    seen: list[str | None] = []

    async def handle(event_type: str, body: bytes) -> None:
        seen.append(current_request_id())

    message = delivery(correlation_id)

    await transport(Mock(handle=handle))._on_message(message)

    assert seen == [bound]
    assert current_request_id() is None
    message.ack.assert_awaited_once()


async def test_delivery_outcomes_are_logged_without_the_message_body(monkeypatch, caplog) -> None:
    monkeypatch.setattr(rabbitmq.asyncio, "sleep", AsyncMock())
    caplog.set_level(logging.DEBUG, logger="app.integrations.rabbitmq")
    outcomes = [None, ValueError("private parser detail"), RuntimeError("database unavailable")]
    handler = Mock(handle=AsyncMock(side_effect=outcomes))
    adapter = transport(handler)
    applied, invalid, pending = delivery(None), delivery(None), delivery(None)

    for message in (applied, invalid, pending):
        await adapter._on_message(message)

    applied.ack.assert_awaited_once()
    invalid.reject.assert_awaited_once_with(requeue=False)
    pending.nack.assert_awaited_once_with(requeue=True)
    key = "communications.channel.history-deleted.v1"
    assert [(record.levelname, record.getMessage()) for record in caplog.records] == [
        ("DEBUG", f"Inbound community event applied type={key} message_id=event-0001"),
        ("WARNING", f"Invalid inbound community event dead-lettered type={key}"),
        ("ERROR", f"Inbound community event remains pending type={key}"),
    ]
    assert "private message body" not in caplog.text
    assert "private parser detail" not in caplog.text
