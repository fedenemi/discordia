import json
import logging
import threading
import urllib.request
from datetime import UTC, datetime, timedelta
from unittest.mock import Mock
from uuid import UUID

import aio_pika
import httpx
import pytest
import urllib3
from fastapi.testclient import TestClient
from opentelemetry.sdk.trace import TracerProvider

from app.core import factory, tracing
from app.core.config import Settings
from app.core.logs import JsonLogFormatter
from app.modules.identity.sessions.login import EstablishedSession
from app.modules.identity.sessions.router import get_login_service

NOW = datetime(2026, 12, 4, 12, 0, tzinfo=UTC)
CALLER_TRACE_ID = "4bf92f3577b34da6a3ce929d0e0e4736"
CALLER_TRACEPARENT = f"00-{CALLER_TRACE_ID}-00f067aa0ba902b7-01"
SPAN_KIND_SERVER = 2
SPAN_KIND_CLIENT = 3
LOGIN = {
    "email": "user@example.test",
    "password": "correct-password",
    "refresh_token_delivery": "body",
}


class SuccessfulLoginService:
    async def establish(self, _command) -> EstablishedSession:
        return EstablishedSession(
            access_token="signed-access-token",
            access_token_expires_at=NOW + timedelta(minutes=15),
            refresh_token="opaque-refresh-token",
            session_id=UUID("00000000-0000-4000-8000-000000000002"),
            session_expires_at=NOW + timedelta(days=7),
            user_id=UUID("00000000-0000-4000-8000-000000000001"),
            is_staff=False,
        )


class JsonLines(logging.Handler):
    """Format each record where it is logged, as the process handler does."""

    def __init__(self) -> None:
        super().__init__()
        self.entries: list[dict] = []
        self.setFormatter(JsonLogFormatter())

    def emit(self, record: logging.LogRecord) -> None:
        self.entries.append(json.loads(self.format(record)))


@pytest.fixture
def application_lines(caplog: pytest.LogCaptureFixture):
    handler = JsonLines()
    caplog.set_level(logging.INFO, logger="app")
    logging.getLogger("app").addHandler(handler)
    try:
        yield handler.entries
    finally:
        logging.getLogger("app").removeHandler(handler)


def application(settings: Settings):
    built = factory.create_app(settings)
    built.dependency_overrides[get_login_service] = lambda: SuccessfulLoginService()
    return built


def libraries_are_patched() -> dict[str, bool]:
    return {
        "httpx": hasattr(httpx.HTTPTransport.handle_request, "__wrapped__"),
        "urllib3": hasattr(urllib3.HTTPConnectionPool.urlopen, "__wrapped__"),
        "aio_pika": hasattr(aio_pika.Exchange.publish, "__wrapped__"),
    }


def exporter_threads() -> list[str]:
    return [thread.name for thread in threading.enumerate() if "Otel" in thread.name]


def login_line(entries: list[dict]) -> dict:
    return next(entry for entry in entries if entry["message"] == "Password login succeeded")


def test_without_an_endpoint_nothing_is_created_patched_or_sent(
    settings: Settings, otel_environment, monkeypatch, application_lines: list[dict]
) -> None:
    create_tracing = Mock(side_effect=AssertionError("tracing must stay off"))
    create_exporter = Mock(side_effect=AssertionError("no exporter may be created"))
    monkeypatch.setattr(factory, "Tracing", create_tracing)
    monkeypatch.setattr(tracing, "OTLPSpanExporter", create_exporter)
    built = application(settings)

    with TestClient(built) as client:
        response = client.post(
            "/api/v1/users/sessions", json=LOGIN, headers={"traceparent": CALLER_TRACEPARENT}
        )
        patched_while_running = libraries_are_patched()
        threads_while_running = exporter_threads()

    assert response.status_code == 201
    create_tracing.assert_not_called()
    create_exporter.assert_not_called()
    assert not getattr(built, "_is_instrumented_by_opentelemetry", False)
    assert patched_while_running == {"httpx": False, "urllib3": False, "aio_pika": False}
    assert threads_while_running == []
    assert "trace_id" not in login_line(application_lines)
    started = next(e for e in application_lines if e["message"] == "Users application started")
    assert started["tracing_enabled"] is False


def test_with_an_endpoint_requests_are_exported_and_logs_name_their_span(
    settings: Settings, otlp_collector, application_lines: list[dict]
) -> None:
    with TestClient(application(settings)) as client:
        response = client.post(
            "/api/v1/users/sessions?probe=query-secret",
            json=LOGIN,
            headers={"traceparent": CALLER_TRACEPARENT},
        )
        assert client.get("/livez").status_code == 200

    assert response.status_code == 201
    spans = otlp_collector.spans()
    server = [span for span in spans if span.kind == SPAN_KIND_SERVER]
    assert [span.name for span in server] == ["POST /api/v1/users/sessions"]
    assert server[0].service_name == "discordia-users"
    assert server[0].trace_id == CALLER_TRACE_ID
    line = login_line(application_lines)
    assert line["trace_id"] == CALLER_TRACE_ID
    assert line["span_id"] == server[0].span_id
    assert all(b"query-secret" not in body for _, _, body in otlp_collector.requests)
    assert all(b"correct-password" not in body for _, _, body in otlp_collector.requests)
    started = next(e for e in application_lines if e["message"] == "Users application started")
    assert started["tracing_enabled"] is True


def test_outbound_http_is_traced_only_while_the_application_runs(
    settings: Settings, otlp_collector
) -> None:
    def call_out(marker: str) -> None:
        httpx.get(f"{otlp_collector.endpoint}/{marker}-httpx")
        urllib3.PoolManager().request("GET", f"{otlp_collector.endpoint}/{marker}-urllib3")
        urllib.request.urlopen(f"{otlp_collector.endpoint}/{marker}-urllib").close()

    call_out("before")
    with TestClient(application(settings)):
        patched_while_running = libraries_are_patched()
        call_out("during")
    call_out("after")

    assert patched_while_running == {"httpx": True, "urllib3": True, "aio_pika": True}
    assert libraries_are_patched() == {"httpx": False, "urllib3": False, "aio_pika": False}
    # Database client spans carry no URL; only the HTTP client spans are compared.
    targets = sorted(
        str(url)
        for span in otlp_collector.spans()
        if span.kind == SPAN_KIND_CLIENT
        and (url := span.attributes.get("http.url") or span.attributes.get("url.full"))
    )
    assert targets == [
        f"{otlp_collector.endpoint}/during-httpx",
        f"{otlp_collector.endpoint}/during-urllib",
        f"{otlp_collector.endpoint}/during-urllib3",
    ]
    assert exporter_threads() == []


def test_query_strings_are_removed_from_server_span_attributes() -> None:
    span = (
        TracerProvider()
        .get_tracer("test")
        .start_span(
            "GET /api/v1/users/admin/users",
            attributes={
                "http.target": "/api/v1/users/admin/users?q=someone%40example.com",
                "http.url": "http://users:8000/api/v1/users/admin/users?q=someone%40example.com",
                "url.query": "q=someone%40example.com",
                "http.method": "GET",
            },
        )
    )

    tracing._remove_query_string(span, {})

    assert dict(span.attributes) == {
        "http.target": "/api/v1/users/admin/users",
        "http.url": "http://users:8000/api/v1/users/admin/users",
        "url.query": "REDACTED",
        "http.method": "GET",
    }
