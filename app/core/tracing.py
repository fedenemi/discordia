"""Trace Users requests with OpenTelemetry when an OTLP endpoint is configured.

Tracing is optional and vendor neutral. With ``OTEL_EXPORTER_OTLP_ENDPOINT`` unset
the application factory never constructs :class:`Tracing`: no exporter, background
thread, library patch or network call exists, and Users behaves exactly as it did
without this module. With it set, spans are exported with OTLP over HTTP to that
endpoint and every log line written inside a span carries its ``trace_id`` and
``span_id`` (see ``app.core.logs``).

The OpenTelemetry SDK reads the rest of its standard configuration from the process
environment by itself: ``OTEL_EXPORTER_OTLP_HEADERS``, ``OTEL_EXPORTER_OTLP_TIMEOUT``,
``OTEL_TRACES_SAMPLER``, ``OTEL_TRACES_SAMPLER_ARG`` and ``OTEL_RESOURCE_ATTRIBUTES``.
Users adds no variable of its own.
"""

from fastapi import FastAPI
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.instrumentation.aio_pika import AioPikaInstrumentor
from opentelemetry.instrumentation.fastapi import FastAPIInstrumentor
from opentelemetry.instrumentation.httpx import HTTPXClientInstrumentor
from opentelemetry.instrumentation.sqlalchemy import SQLAlchemyInstrumentor
from opentelemetry.instrumentation.urllib import URLLibInstrumentor
from opentelemetry.instrumentation.urllib3 import URLLib3Instrumentor
from opentelemetry.sdk.resources import SERVICE_NAME, Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor
from opentelemetry.trace import Span
from sqlalchemy.ext.asyncio import AsyncEngine
from starlette.types import Scope

from app.core.config import TelemetrySettings

# Probes run every few seconds and would bury real requests in identical traces.
_UNTRACED_URLS = "/livez$,/readyz$"
_QUERY_BEARING_ATTRIBUTES = ("http.target", "http.url", "url.full")
# Every HTTP client library Users calls out with, plus the broker client:
# httpx (Datadog gauges), urllib3 (Cloudinary SDK), urllib (Google signing keys).
_CLIENT_INSTRUMENTORS = (
    HTTPXClientInstrumentor,
    URLLib3Instrumentor,
    URLLibInstrumentor,
    AioPikaInstrumentor,
)


class Tracing:
    """Own the tracer provider and library instrumentation of one application.

    The provider is created without a span processor, so constructing this object
    and instrumenting the FastAPI application at import time starts no thread and
    opens no connection; :meth:`start` adds the exporter when the lifespan begins.

    The provider is passed to each instrumentation explicitly instead of being
    installed as the process-global provider. A global provider can be set only
    once per process, which would make a second application object (every test
    builds its own) silently keep exporting through the first one's settings.

    HTTP client and broker instrumentation patch their libraries for the whole
    process, so :meth:`stop` must run to undo them. One object serves exactly one
    lifespan: a stopped provider drops later spans and cannot be restarted.
    """

    def __init__(self, settings: TelemetrySettings) -> None:
        self._provider = TracerProvider(
            resource=Resource.create({SERVICE_NAME: settings.service_name})
        )

    def instrument_application(self, application: FastAPI) -> None:
        """Create one server span per request, continuing a caller's trace context.

        The low-level ASGI ``receive``/``send`` child spans are left out: they
        repeat the server span's timing and triple the exported volume.
        """
        FastAPIInstrumentor.instrument_app(
            application,
            tracer_provider=self._provider,
            excluded_urls=_UNTRACED_URLS,
            server_request_hook=_remove_query_string,
            exclude_spans=["receive", "send"],
        )

    def start(self, engine: AsyncEngine) -> None:
        """Begin exporting and trace SQL, outbound HTTP and RabbitMQ publication.

        SQL is traced through SQLAlchemy rather than asyncpg because SQLAlchemy
        runs statements through asyncpg prepared statements, which the asyncpg
        instrumentation does not observe. Spans record the statement text with its
        placeholders, never the bound values. The exporter sends batches from its
        own thread, so a slow or unreachable collector cannot delay a request.
        """
        self._provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter()))
        SQLAlchemyInstrumentor().instrument(
            engine=engine.sync_engine, tracer_provider=self._provider
        )
        for instrumentor in _CLIENT_INSTRUMENTORS:
            instrumentor().instrument(tracer_provider=self._provider)

    def stop(self) -> None:
        """Remove the library patches and flush pending spans once.

        Flushing waits for the collector for at most the OTLP export timeout, so an
        unreachable collector can delay process exit by that bounded time.
        """
        for instrumentor in _CLIENT_INSTRUMENTORS:
            instrumentor().uninstrument()
        SQLAlchemyInstrumentor().uninstrument()
        self._provider.shutdown()


def _remove_query_string(span: Span, _scope: Scope) -> None:
    """Keep request query strings out of exported server spans.

    The instrumentation copies the full request target onto the span and redacts
    only a fixed list of signature parameters. Users' staff account search takes an
    email or name prefix in its query, and a tracing backend is a third party just
    like a log store, so the query is removed from every server span.
    """
    attributes = getattr(span, "attributes", None) or {}
    for name in _QUERY_BEARING_ATTRIBUTES:
        value = attributes.get(name)
        if isinstance(value, str) and "?" in value:
            span.set_attribute(name, value.split("?", 1)[0])
    if attributes.get("url.query"):
        span.set_attribute("url.query", "REDACTED")
