"""Prove tracing is off without an OTLP endpoint and exports over OTLP/HTTP with one."""

import json
import logging
import threading
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from opentelemetry.instrumentation.aio_pika import AioPikaInstrumentor
from opentelemetry.instrumentation.httpx import HTTPXClientInstrumentor
from opentelemetry.instrumentation.pymongo import PymongoInstrumentor
from opentelemetry.proto.collector.trace.v1.trace_service_pb2 import ExportTraceServiceRequest

from app.core import factory
from app.core.factory import create_app
from app.core.logs import JsonLogFormatter
from app.core.tracing import Tracing, configure_tracing

_INSTRUMENTORS = (HTTPXClientInstrumentor, PymongoInstrumentor, AioPikaInstrumentor)


@pytest.fixture(autouse=True)
def clean_otel_environment(monkeypatch) -> None:
    """Start every test from the default state: no OpenTelemetry variable set."""
    for name in (
        "OTEL_EXPORTER_OTLP_ENDPOINT",
        "OTEL_EXPORTER_OTLP_HEADERS",
        "OTEL_SERVICE_NAME",
        "OTEL_RESOURCE_ATTRIBUTES",
        "OTEL_TRACES_SAMPLER",
        "OTEL_TRACES_SAMPLER_ARG",
    ):
        monkeypatch.delenv(name, raising=False)


@pytest.fixture
def collector() -> Iterator[SimpleNamespace]:
    """Run a loopback HTTP server that records OTLP exports and one probed GET."""
    posts: list[tuple[str, dict[str, str], bytes]] = []
    gets: list[dict[str, str]] = []

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            body = self.rfile.read(int(self.headers["Content-Length"]))
            posts.append((self.path, {k.lower(): v for k, v in self.headers.items()}, body))
            self._answer()

        def do_GET(self) -> None:
            gets.append({k.lower(): v for k, v in self.headers.items()})
            self._answer()

        def _answer(self) -> None:
            self.send_response(200)
            self.send_header("Content-Length", "0")
            self.end_headers()

        def log_message(self, *_: object) -> None:
            """Keep the test output free of the server's own access lines."""

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield SimpleNamespace(url=f"http://127.0.0.1:{server.server_port}", posts=posts, gets=gets)
    server.shutdown()
    server.server_close()
    thread.join()


def _exporter_threads() -> list[str]:
    return [thread.name for thread in threading.enumerate() if "Otel" in thread.name]


def _exported(collector: SimpleNamespace) -> SimpleNamespace:
    """Decode every recorded export into service names, span names and trace ids."""
    services: set[str] = set()
    spans: list[tuple[str, str]] = []
    for _path, _headers, body in collector.posts:
        for resource_spans in ExportTraceServiceRequest.FromString(body).resource_spans:
            services.update(
                attribute.value.string_value
                for attribute in resource_spans.resource.attributes
                if attribute.key == "service.name"
            )
            spans.extend(
                (span.name, span.trace_id.hex())
                for scope_spans in resource_spans.scope_spans
                for span in scope_spans.spans
            )
    return SimpleNamespace(services=services, spans=spans)


@pytest.mark.parametrize("endpoint", [None, "", "   "])
def test_without_an_endpoint_nothing_is_instrumented_started_or_exported(monkeypatch, endpoint):
    def forbidden(*_: object, **__: object) -> None:
        raise AssertionError("an OTLP exporter was created while tracing is off")

    if endpoint is not None:
        monkeypatch.setenv("OTEL_EXPORTER_OTLP_ENDPOINT", endpoint)
    monkeypatch.setattr(
        "opentelemetry.exporter.otlp.proto.http.trace_exporter.OTLPSpanExporter", forbidden
    )

    application = create_app()
    response = TestClient(application).get("/livez")

    assert response.status_code == 200
    assert application.state.tracing is None
    assert configure_tracing(FastAPI()) is None
    assert not getattr(application, "_is_instrumented_by_opentelemetry", False)
    assert not any(item().is_instrumented_by_opentelemetry for item in _INSTRUMENTORS)
    assert _exporter_threads() == []


@pytest.mark.parametrize(
    ("configured_name", "exported_name"),
    [(None, "discordia-communications"), ("communications-canary", "communications-canary")],
)
def test_with_an_endpoint_requests_and_outbound_calls_are_exported_over_otlp_http(
    monkeypatch, collector, configured_name, exported_name
):
    monkeypatch.setenv("OTEL_EXPORTER_OTLP_ENDPOINT", collector.url)
    monkeypatch.setenv("OTEL_EXPORTER_OTLP_HEADERS", "x-collector-tenant=discordia")
    if configured_name is not None:
        monkeypatch.setenv("OTEL_SERVICE_NAME", configured_name)
    application = FastAPI()
    lines: list[dict[str, object]] = []

    @application.get("/ping")
    async def ping() -> dict[str, bool]:
        record = logging.LogRecord("app.test", logging.INFO, __file__, 1, "pinged", (), None)
        lines.append(json.loads(JsonLogFormatter().format(record)))
        async with httpx.AsyncClient() as client:
            await client.get(f"{collector.url}/internal/v1/probe")
        return {"ok": True}

    tracing = configure_tracing(application)
    assert isinstance(tracing, Tracing)
    try:
        assert TestClient(application).get("/ping").status_code == 200
        assert all(item().is_instrumented_by_opentelemetry for item in _INSTRUMENTORS)
        assert _exporter_threads() != []
    finally:
        tracing.shutdown()

    exported = _exported(collector)
    trace_id = str(lines[0]["trace_id"])
    assert {path for path, _headers, _body in collector.posts} == {"/v1/traces"}
    assert collector.posts[0][1]["content-type"] == "application/x-protobuf"
    assert collector.posts[0][1]["x-collector-tenant"] == "discordia"
    assert exported.services == {exported_name}
    assert ("GET /ping", trace_id) in exported.spans
    assert ("GET", trace_id) in exported.spans
    assert all("http send" not in name for name, _trace in exported.spans)
    assert collector.gets[0]["traceparent"].split("-")[1] == trace_id
    assert not any(item().is_instrumented_by_opentelemetry for item in _INSTRUMENTORS)
    assert _exporter_threads() == []


def test_application_factory_enables_tracing_from_the_environment(monkeypatch, collector):
    monkeypatch.setenv("OTEL_EXPORTER_OTLP_ENDPOINT", collector.url)

    application = create_app()
    try:
        assert isinstance(application.state.tracing, Tracing)
        assert TestClient(application).get("/livez").status_code == 200
    finally:
        application.state.tracing.shutdown()

    assert any(name == "GET /livez" for name, _trace in _exported(collector).spans)


@pytest.mark.parametrize("runtime_stop_fails", [False, True])
async def test_lifespan_shuts_tracing_down_after_the_runtime(
    monkeypatch, settings, runtime_stop_fails
):
    order: list[str] = []

    async def stop_runtime(_application: FastAPI) -> None:
        order.append("runtime")
        if runtime_stop_fails:
            raise RuntimeError("broker close failed")

    application = FastAPI()
    application.state.mongo_database = MagicMock()
    application.state.tracing = SimpleNamespace(shutdown=lambda: order.append("tracing"))
    monkeypatch.setattr(factory, "_configure_runtime", lambda *_: None)
    monkeypatch.setattr(factory, "_start_runtime", AsyncMock())
    monkeypatch.setattr(factory, "_stop_runtime", stop_runtime)

    if runtime_stop_fails:
        with pytest.raises(RuntimeError, match="broker close failed"):
            async with factory._application_lifespan(application, settings):
                pass
    else:
        async with factory._application_lifespan(application, settings):
            assert order == []

    assert order == ["runtime", "tracing"]
