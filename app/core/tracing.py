"""Export OpenTelemetry traces when, and only when, a collector endpoint is set.

Tracing is vendor neutral: spans leave the process as OTLP over HTTP and the
operator points the standard ``OTEL_*`` variables at whichever backend is in
use. ``OTEL_EXPORTER_OTLP_ENDPOINT`` is the switch. Without it no tracer
provider, exporter or background thread is created, nothing is patched and no
network call is made, so the service behaves exactly as it did before.

This module reads only the endpoint (to decide and validate) and the service
name. Every other standard variable, such as ``OTEL_EXPORTER_OTLP_HEADERS``,
``OTEL_TRACES_SAMPLER`` or the batch processor limits, is read by the
OpenTelemetry SDK itself from the process environment. For that reason these
variables are process environment only and are not loaded from ``.env``.

The provider is passed explicitly to each instrumentation instead of being
registered globally, so its lifetime belongs to one application and tests can
create several applications in one process. The Datadog business gauges in
``app/integrations/datadog.py`` are a separate, unrelated exporter.
"""

import asyncio
import logging
from typing import Any

import httpx
from fastapi import FastAPI
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.instrumentation.aio_pika import AioPikaInstrumentor
from opentelemetry.instrumentation.asgi import get_host_port_url_tuple
from opentelemetry.instrumentation.fastapi import FastAPIInstrumentor
from opentelemetry.instrumentation.httpx import HTTPXClientInstrumentor
from opentelemetry.instrumentation.sqlalchemy import SQLAlchemyInstrumentor
from opentelemetry.sdk.resources import SERVICE_NAME, Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor
from opentelemetry.trace import Span
from pydantic import AnyHttpUrl, Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy.ext.asyncio import AsyncEngine

logger = logging.getLogger(__name__)

_UNTRACED_PATHS = "livez,readyz"


class TracingSettings(BaseSettings):
    """Decide whether tracing is on and validate the two values this service reads.

    A blank endpoint means "off", matching how a deployment leaves an unused
    variable empty. A configured endpoint must be an HTTP(S) URL without embedded
    credentials: collector credentials belong in ``OTEL_EXPORTER_OTLP_HEADERS``,
    which is never read or logged here.
    """

    model_config = SettingsConfigDict(env_prefix="OTEL_", extra="ignore")

    exporter_otlp_endpoint: AnyHttpUrl | None = None
    service_name: str = Field(default="discordia-servers", min_length=1)

    @field_validator("exporter_otlp_endpoint", mode="before")
    @classmethod
    def blank_endpoint_disables_tracing(cls, value: object) -> object:
        return None if isinstance(value, str) and not value.strip() else value

    @field_validator("exporter_otlp_endpoint")
    @classmethod
    def endpoint_must_not_embed_credentials(cls, value: AnyHttpUrl | None) -> AnyHttpUrl | None:
        if value is not None and (value.username is not None or value.password is not None):
            raise ValueError("OTLP endpoint must not embed credentials")
        return value

    @property
    def enabled(self) -> bool:
        return self.exporter_otlp_endpoint is not None


def _hide_query_string(span: Span, scope: dict[str, Any]) -> None:
    """Replace the request URL attributes that would carry user-typed search text.

    The ASGI instrumentation records the full URL; Servers' query strings hold
    member and server search terms that must not be copied to a tracing backend.
    The path, which holds the resource identifiers, is kept. Both the current and
    the newer attribute names are overwritten so an opt-in to the newer HTTP
    semantic conventions does not reintroduce the value.
    """
    if scope.get("query_string") and span.is_recording():
        span.set_attribute("http.url", get_host_port_url_tuple(scope)[2])
        span.set_attribute("url.query", "REDACTED")


class Tracing:
    """Own the tracer provider and instrumentation of one application instance.

    Every method is a no-op when tracing is disabled, so the application factory
    wires it unconditionally and the off state needs no branches there.

    When enabled, the constructor creates the provider and a batch processor,
    whose daemon thread exports finished spans in the background; an unreachable
    collector therefore never blocks a request, and spans are dropped once the
    bounded queue is full. Inbound HTTP and the outbound HTTP client are
    instrumented per instance. The SQLAlchemy and aio-pika instrumentations
    patch their libraries process-wide and are undone by :meth:`shutdown`, which
    also flushes pending spans within the exporter's own timeout.
    """

    def __init__(self, settings: TracingSettings) -> None:
        self._provider: TracerProvider | None = None
        if not settings.enabled:
            return
        self._provider = TracerProvider(
            resource=Resource.create({SERVICE_NAME: settings.service_name})
        )
        self._provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter()))
        logger.info("Tracing enabled service_name=%s protocol=otlp-http", settings.service_name)

    @property
    def enabled(self) -> bool:
        return self._provider is not None

    def instrument_app(self, application: FastAPI) -> None:
        """Trace inbound requests; must run before the application handles any.

        Health probes are excluded because they would dominate the trace volume,
        and the per-message ``receive``/``send`` child spans are omitted so one
        request is one server span plus its database and outbound children.
        """
        if self._provider is None:
            return
        FastAPIInstrumentor.instrument_app(
            application,
            tracer_provider=self._provider,
            excluded_urls=_UNTRACED_PATHS,
            exclude_spans=["receive", "send"],
            server_request_hook=_hide_query_string,
        )

    def instrument_http_client(self, client: httpx.AsyncClient) -> None:
        """Trace calls made by one process-owned client and propagate the context."""
        if self._provider is not None:
            HTTPXClientInstrumentor.instrument_client(client, tracer_provider=self._provider)

    def instrument_engine(self, engine: AsyncEngine) -> None:
        """Trace statements of the application engine; parameters are not recorded."""
        if self._provider is not None:
            SQLAlchemyInstrumentor().instrument(
                engine=engine.sync_engine, tracer_provider=self._provider
            )

    def instrument_broker(self) -> None:
        """Trace RabbitMQ publications and deliveries made through aio-pika.

        Publication adds the trace context to the AMQP message headers; the JSON
        event envelope and its four members are left untouched.
        """
        if self._provider is not None:
            AioPikaInstrumentor().instrument(tracer_provider=self._provider)

    async def shutdown(self) -> None:
        """Undo library patches and flush pending spans without blocking the loop."""
        if self._provider is None:
            return
        for instrumentor in (SQLAlchemyInstrumentor(), AioPikaInstrumentor()):
            if instrumentor.is_instrumented_by_opentelemetry:
                instrumentor.uninstrument()
        await asyncio.to_thread(self._provider.shutdown)
