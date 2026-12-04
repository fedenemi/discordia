"""Verify tracing stays inert when unset and exports correlated spans when set."""

import json
import logging
import threading
from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import aio_pika
import httpx
import pytest
from fastapi.testclient import TestClient
from opentelemetry import trace
from pydantic import ValidationError

from app.core import factory, tracing
from app.core.config import RabbitMqSettings, Settings
from app.core.request_context import REQUEST_ID_HEADER
from app.core.tracing import Tracing, TracingSettings
from app.integrations.rabbitmq import RabbitMqCommunityTransport
from app.modules.community.community_events import MEMBERSHIP_EVENT

pytestmark = pytest.mark.usefixtures("restore_logging")


def attributes(span) -> dict[str, str]:
    return {item.key: item.value.string_value for item in span.attributes}


def exporter_threads() -> list[str]:
    return [item.name for item in threading.enumerate() if "Otel" in item.name]


@pytest.fixture
def unset(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in ("OTEL_EXPORTER_OTLP_ENDPOINT", "OTEL_SERVICE_NAME"):
        monkeypatch.delenv(name, raising=False)


def test_tracing_is_off_by_default_and_a_blank_endpoint_keeps_it_off(monkeypatch, unset) -> None:
    assert TracingSettings().enabled is False
    monkeypatch.setenv("OTEL_EXPORTER_OTLP_ENDPOINT", "  ")
    assert TracingSettings().enabled is False


def test_endpoint_and_service_name_use_the_standard_variables(monkeypatch, unset) -> None:
    monkeypatch.setenv("OTEL_EXPORTER_OTLP_ENDPOINT", "https://collector.example:4318")
    assert TracingSettings().enabled is True
    assert TracingSettings().service_name == "discordia-servers"
    monkeypatch.setenv("OTEL_SERVICE_NAME", "discordia-servers-staging")
    assert TracingSettings().service_name == "discordia-servers-staging"


@pytest.mark.parametrize(
    "endpoint", ["collector:4318", "grpc://collector:4317", "https://user:secret@collector.example"]
)
def test_invalid_endpoint_fails_settings_validation(monkeypatch, unset, settings, endpoint) -> None:
    monkeypatch.setenv("OTEL_EXPORTER_OTLP_ENDPOINT", endpoint)

    with pytest.raises(ValidationError):
        TracingSettings()
    with pytest.raises(ValidationError):
        Settings(_env_file=None, database=settings.database)


def test_env_file_cannot_enable_tracing_the_sdk_would_not_see(unset, settings, tmp_path) -> None:
    env_file = tmp_path / ".env"
    env_file.write_text("OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318\n", encoding="utf-8")

    assert Settings(_env_file=env_file, database=settings.database).tracing.enabled is False


def test_unset_endpoint_creates_no_exporter_thread_or_patch(monkeypatch, unset, settings) -> None:
    def forbidden(*arguments: object, **options: object) -> None:
        raise AssertionError("tracing must stay inert without an endpoint")

    for name in ("OTLPSpanExporter", "BatchSpanProcessor", "TracerProvider"):
        monkeypatch.setattr(tracing, name, forbidden)
    for instrumentor in (
        tracing.FastAPIInstrumentor,
        tracing.HTTPXClientInstrumentor,
        tracing.SQLAlchemyInstrumentor,
        tracing.AioPikaInstrumentor,
    ):
        monkeypatch.setattr(instrumentor, "instrument", forbidden)
    monkeypatch.setattr(tracing.FastAPIInstrumentor, "instrument_app", forbidden)
    monkeypatch.setattr(tracing.HTTPXClientInstrumentor, "instrument_client", forbidden)
    threads_before = exporter_threads()
    application = factory.create_app(Settings(_env_file=None, database=settings.database))

    with TestClient(application) as client:
        response = client.get("/openapi.json")

    assert response.status_code == 200
    assert application.state.tracing.enabled is False
    assert "traceparent" not in response.headers
    assert exporter_threads() == threads_before
    assert not hasattr(aio_pika.Exchange.publish, "__wrapped__")


def test_configured_endpoint_exports_request_spans_and_correlates_log_lines(
    otlp_sink, settings, capsys
) -> None:
    application = factory.create_app(Settings(_env_file=None, database=settings.database))

    @application.get("/probe")
    async def probe() -> dict[str, bool]:
        logging.getLogger("app.probe").info("Probe handled")
        return {"traced": trace.get_current_span().get_span_context().is_valid}

    with TestClient(application) as client:
        response = client.get(
            "/probe?q=private-search", headers={REQUEST_ID_HEADER: "kong-request-0004"}
        )
        client.get("/livez")

    assert response.json() == {"traced": True}
    assert otlp_sink.paths and set(otlp_sink.paths) == {"/v1/traces"}
    assert otlp_sink.service_names() == {"discordia-servers"}
    (span,) = otlp_sink.spans()
    assert span.name == "GET /probe"
    assert attributes(span)["http.url"] == "http://testserver/probe"
    assert "private-search" not in str(span)
    records = [json.loads(line) for line in capsys.readouterr().out.splitlines()]
    (record,) = [item for item in records if item["logger"] == "app.probe"]
    assert record["request_id"] == "kong-request-0004"
    assert record["trace_id"] == span.trace_id.hex()
    assert record["span_id"] == span.span_id.hex()
    assert application.state.tracing.enabled is True


async def test_outbound_client_calls_are_traced_and_propagate_the_context(otlp_sink) -> None:
    seen: list[httpx.Request] = []

    def respond(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(204)

    owner = Tracing(TracingSettings())
    async with httpx.AsyncClient(
        base_url="http://communications", transport=httpx.MockTransport(respond)
    ) as client:
        owner.instrument_http_client(client)
        await client.post("/internal/v1/message-report-target-decisions", json={})
    await owner.shutdown()

    (span,) = otlp_sink.spans()
    assert span.name == "POST"
    assert seen[0].headers["traceparent"].split("-")[1] == span.trace_id.hex()


async def test_published_event_gets_a_span_and_trace_headers_but_an_untouched_body(
    otlp_sink,
) -> None:
    underlay = Mock(basic_publish=AsyncMock(return_value=True))
    channel = Mock(is_closed=False, get_underlay_channel=AsyncMock(return_value=underlay))
    channel._connection = SimpleNamespace(url=SimpleNamespace(host="broker", port=5672))
    adapter = RabbitMqCommunityTransport(
        RabbitMqSettings(host="test-only", user="test-only", password="test-only"), Mock()
    )
    adapter._exchange = aio_pika.Exchange(channel, "discordia.events", aio_pika.ExchangeType.TOPIC)
    body = b'{"id":"1","type":"servers.membership_changed.v1","occurred_at":"x","payload":{}}'
    owner = Tracing(TracingSettings())

    owner.instrument_broker()
    assert hasattr(aio_pika.Queue.consume, "__wrapped__")
    await adapter.publish(uuid4(), datetime.now(UTC), MEMBERSHIP_EVENT, body)
    await owner.shutdown()
    await adapter.publish(uuid4(), datetime.now(UTC), MEMBERSHIP_EVENT, body)

    traced, untraced = (call.kwargs for call in underlay.basic_publish.await_args_list)
    (span,) = otlp_sink.spans()
    assert MEMBERSHIP_EVENT in span.name
    assert traced["body"] == untraced["body"] == body
    assert traced["properties"].headers["traceparent"].split("-")[1] == span.trace_id.hex()
    assert traced["properties"].correlation_id is None
    assert "traceparent" not in (untraced["properties"].headers or {})
    assert not hasattr(aio_pika.Queue.consume, "__wrapped__")
