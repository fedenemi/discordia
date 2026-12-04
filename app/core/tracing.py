"""Export OpenTelemetry traces only when an OTLP endpoint is configured.

Tracing is controlled by the standard OpenTelemetry variables read from the
process environment, never by service-specific ones. Without
``OTEL_EXPORTER_OTLP_ENDPOINT`` nothing here is imported or started: no
exporter, no background thread and no network call. The SDK and the
instrumentation packages are imported inside ``configure_tracing`` for that
reason.
"""

import logging
import os
from dataclasses import dataclass
from typing import Any

from fastapi import FastAPI

logger = logging.getLogger(__name__)

ENDPOINT_VARIABLE = "OTEL_EXPORTER_OTLP_ENDPOINT"
DEFAULT_SERVICE_NAME = "discordia-communications"


@dataclass(frozen=True)
class Tracing:
    """Own the tracer provider and the instrumentations activated with it."""

    application: FastAPI
    provider: Any
    instrumentors: tuple[Any, ...]

    def shutdown(self) -> None:
        """Remove the instrumentations, then flush and stop the exporter.

        Flushing waits for the collector for a bounded time, so the lifespan
        calls this from a worker thread after every other resource has closed.
        """
        from opentelemetry.instrumentation.fastapi import FastAPIInstrumentor

        for instrumentor in self.instrumentors:
            instrumentor.uninstrument()
        FastAPIInstrumentor.uninstrument_app(self.application)
        self.provider.shutdown()


def configure_tracing(application: FastAPI) -> Tracing | None:
    """Instrument the process when an OTLP endpoint is set; otherwise do nothing.

    Spans are exported with OTLP over HTTP by a batching background thread. The
    endpoint, headers, sampler and service name all come from the standard
    variables; only a missing service name is defaulted. Inbound HTTP and the
    WebSocket handshake, outbound HTTPX calls, MongoDB commands and RabbitMQ
    publish/consume get spans. Per-frame WebSocket spans are excluded: a
    connection lives for hours and would bury its trace in receive/send spans.
    """
    if not os.environ.get(ENDPOINT_VARIABLE, "").strip():
        return None
    from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
    from opentelemetry.instrumentation.aio_pika import AioPikaInstrumentor
    from opentelemetry.instrumentation.fastapi import FastAPIInstrumentor
    from opentelemetry.instrumentation.httpx import HTTPXClientInstrumentor
    from opentelemetry.instrumentation.pymongo import PymongoInstrumentor
    from opentelemetry.sdk.resources import SERVICE_NAME, Resource
    from opentelemetry.sdk.trace import TracerProvider
    from opentelemetry.sdk.trace.export import BatchSpanProcessor

    resource = Resource.create()
    if str(resource.attributes.get(SERVICE_NAME, "")).startswith("unknown_service"):
        resource = resource.merge(Resource({SERVICE_NAME: DEFAULT_SERVICE_NAME}))
    provider = TracerProvider(resource=resource)
    provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter()))
    FastAPIInstrumentor.instrument_app(
        application, tracer_provider=provider, exclude_spans=["receive", "send"]
    )
    instrumentors = (HTTPXClientInstrumentor(), PymongoInstrumentor(), AioPikaInstrumentor())
    for instrumentor in instrumentors:
        instrumentor.instrument(tracer_provider=provider)
    logger.info("OpenTelemetry tracing enabled for %s", resource.attributes[SERVICE_NAME])
    return Tracing(application, provider, instrumentors)
