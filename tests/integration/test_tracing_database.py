"""Verify PostgreSQL statements become child spans without their bound values."""

from opentelemetry.sdk.trace import TracerProvider
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.tracing import Tracing, TracingSettings


async def test_statement_on_an_instrumented_engine_is_exported_under_the_active_span(
    otlp_sink, runtime_engine: AsyncEngine
) -> None:
    owner = Tracing(TracingSettings())
    owner.instrument_engine(runtime_engine)

    with TracerProvider().get_tracer("test").start_as_current_span("request") as parent:
        async with runtime_engine.connect() as connection:
            await connection.execute(text("SELECT :probe AS probe"), {"probe": "private-value"})
    await owner.shutdown()

    request = parent.get_span_context()
    statements = [span for span in otlp_sink.spans() if span.name.startswith("SELECT")]
    assert statements
    for span in statements:
        assert span.trace_id == request.trace_id.to_bytes(16, "big")
        assert span.parent_span_id == request.span_id.to_bytes(8, "big")
        members = {item.key: item.value.string_value for item in span.attributes}
        assert members["db.system"] == "postgresql"
        assert "probe" in members["db.statement"]
    assert "private-value" not in str(otlp_sink.requests)


async def test_engine_is_left_uninstrumented_after_shutdown(
    otlp_sink, runtime_engine: AsyncEngine
) -> None:
    owner = Tracing(TracingSettings())
    owner.instrument_engine(runtime_engine)
    await owner.shutdown()

    async with runtime_engine.connect() as connection:
        await connection.execute(text("SELECT 1"))

    assert otlp_sink.spans() == []
