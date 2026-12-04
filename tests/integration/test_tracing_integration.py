import json
import os
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID

import aio_pika
import pytest
from dotenv import dotenv_values
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.config import RabbitMqSettings, TelemetrySettings
from app.core.tracing import Tracing
from app.integrations.rabbitmq import EVENTS_EXCHANGE, RabbitMqIdentityEventPublisher
from app.modules.identity.recovery.publisher import SerializedRecoveryEvent

SPAN_KIND_PRODUCER = 4
EVENT_TYPE = "users.password_recovery_requested.v1"


def rabbitmq_settings() -> RabbitMqSettings:
    """Load disposable broker credentials without placing them in pytest output."""
    if os.getenv("RUN_RABBITMQ_INTEGRATION_TESTS") != "1":
        pytest.skip("set RUN_RABBITMQ_INTEGRATION_TESTS=1 to use isolated RabbitMQ")
    env_file = Path(os.getenv("RABBITMQ_TEST_ENV_FILE", "../discordia-infra/.env.test"))
    values = dotenv_values(env_file) if env_file.exists() else {}

    def value(name: str, default: str = "") -> str:
        return os.getenv(name) or str(values.get(name, default))

    return RabbitMqSettings(
        host=value("RABBITMQ_HOST", "127.0.0.1"),
        port=int(value("RABBITMQ_PORT", "5673")),
        user=value("RABBITMQ_USER"),
        password=value("RABBITMQ_PASSWORD"),
        virtual_host=value("RABBITMQ_VIRTUAL_HOST", "/"),
    )


@pytest.mark.integration
async def test_sql_statements_are_traced_with_placeholders_and_never_bound_values(
    runtime_engine: AsyncEngine, otlp_collector
) -> None:
    tracing = Tracing(TelemetrySettings())
    tracing.start(runtime_engine)
    try:
        async with runtime_engine.connect() as connection:
            echoed = await connection.scalar(
                text("SELECT CAST(:probe AS text)"), {"probe": "bound-value-secret"}
            )
    finally:
        tracing.stop()

    assert echoed == "bound-value-secret"
    statements = [
        str(span.attributes.get("db.statement") or span.attributes.get("db.query.text"))
        for span in otlp_collector.spans()
        if "db.statement" in span.attributes or "db.query.text" in span.attributes
    ]
    assert any("SELECT CAST($1" in statement for statement in statements)
    assert all(b"bound-value-secret" not in body for _, _, body in otlp_collector.requests)


@pytest.mark.integration
async def test_published_event_is_traced_through_amqp_headers_not_its_envelope(
    runtime_engine: AsyncEngine, otlp_collector
) -> None:
    settings = rabbitmq_settings()
    connection = await aio_pika.connect(**settings.connection_parameters)
    channel = await connection.channel()
    exchange = await channel.declare_exchange(
        EVENTS_EXCHANGE, aio_pika.ExchangeType.TOPIC, durable=True
    )
    queue = await channel.declare_queue(exclusive=True, auto_delete=True)
    await queue.bind(exchange, EVENT_TYPE)
    envelope = {
        "id": "00000000-0000-4000-8000-000000000211",
        "type": EVENT_TYPE,
        "occurred_at": "2026-12-04T12:00:00Z",
        "payload": {"protected": "event"},
    }
    event = SerializedRecoveryEvent(
        event_id=UUID(envelope["id"]),
        event_type=EVENT_TYPE,
        occurred_at=datetime(2026, 12, 4, 12, 0, tzinfo=UTC),
        body=json.dumps(envelope).encode(),
    )
    publisher = RabbitMqIdentityEventPublisher(settings)
    tracing = Tracing(TelemetrySettings())
    tracing.start(runtime_engine)
    try:
        await publisher.publish(event)
        message = await queue.get(timeout=2)
        await message.ack()
    finally:
        tracing.stop()
        await publisher.close()
        await connection.close()

    assert list(json.loads(message.body)) == ["id", "type", "occurred_at", "payload"]
    assert message.body == event.body
    assert message.correlation_id is None
    produced = [span for span in otlp_collector.spans() if span.kind == SPAN_KIND_PRODUCER]
    assert len(produced) == 1
    assert str(message.headers["traceparent"]).split("-")[1] == produced[0].trace_id
    assert all(b"protected" not in body for _, _, body in otlp_collector.requests)
