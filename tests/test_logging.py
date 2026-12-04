"""Verify the JSON log line contract, the level setting and what must never be logged."""

import io
import json
import logging
import sys
from collections.abc import Iterator
from datetime import datetime

import pytest
from opentelemetry.sdk.trace import TracerProvider
from pydantic import ValidationError

from app.core.config import LoggingSettings
from app.core.logs import JsonLogFormatter, configure_logging
from app.core.request_context import bound_request_id

_CONFIGURED = (
    "",
    "uvicorn",
    "uvicorn.error",
    "uvicorn.access",
    "pymongo",
    "aio_pika",
    "aiormq",
    "httpcore",
    "urllib3",
)


def _record(message: str = "Message stored", *args: object, name: str = "app.test", **extra):
    record = logging.LogRecord(name, logging.INFO, __file__, 1, message, args, None)
    vars(record).update(extra)
    return record


def _line(record: logging.LogRecord) -> dict[str, object]:
    text = JsonLogFormatter().format(record)
    assert "\n" not in text
    return json.loads(text)


@pytest.fixture
def restored_loggers() -> Iterator[None]:
    """Put back every logger ``configure_logging`` touches, including pytest's handlers."""
    loggers = [logging.getLogger(name) for name in _CONFIGURED]
    saved = [(item, item.level, item.propagate, list(item.handlers)) for item in loggers]
    root = logging.getLogger()
    # Importing ``app.main`` elsewhere in the session may already have installed the handler.
    root.handlers[:] = [
        item for item in root.handlers if not isinstance(item.formatter, JsonLogFormatter)
    ]
    yield
    for item, level, propagate, handlers in saved:
        item.setLevel(level)
        item.propagate = propagate
        item.handlers[:] = handlers


def test_line_has_the_shared_members_in_order_and_a_utc_timestamp():
    line = _line(_record("Message %s stored", "42"))

    assert list(line) == ["timestamp", "level", "logger", "message", "service"]
    assert line["level"] == "INFO"
    assert line["logger"] == "app.test"
    assert line["message"] == "Message 42 stored"
    assert line["service"] == "communications"
    assert str(line["timestamp"]).endswith("Z")
    assert datetime.fromisoformat(str(line["timestamp"])).utcoffset().total_seconds() == 0


def test_request_id_appears_only_while_one_is_bound():
    with bound_request_id("kong-request-0001"):
        bound = _line(_record())

    assert bound["request_id"] == "kong-request-0001"
    assert "request_id" not in _line(_record())


def test_active_span_ids_are_added_to_the_line():
    tracer = TracerProvider().get_tracer("test")
    with tracer.start_as_current_span("operation") as span:
        line = _line(_record())

    context = span.get_span_context()
    assert line["trace_id"] == format(context.trace_id, "032x")
    assert line["span_id"] == format(context.span_id, "016x")
    assert "trace_id" not in _line(_record())


def test_exception_is_one_member_and_the_line_stays_single():
    try:
        raise RuntimeError("broker\nunavailable")
    except RuntimeError:
        record = _record("Publish failed")
        record.exc_info = sys.exc_info()

    line = _line(record)

    assert "RuntimeError: broker\nunavailable" in str(line["exception"])
    assert "Traceback" in str(line["exception"])


def test_extra_fields_are_added_but_cannot_replace_the_shared_members():
    line = _line(_record(channel_id="c-1", service="spoofed", level="spoofed"))

    assert line["channel_id"] == "c-1"
    assert line["service"] == "communications"
    assert line["level"] == "INFO"


@pytest.mark.parametrize(
    ("name", "message", "arguments", "expected"),
    [
        (
            "uvicorn.access",
            '%s - "%s %s HTTP/%s" %d',
            ("10.0.0.1:1", "GET", "/api/v1/messages/search?q=private+words", "1.1", 200),
            '10.0.0.1:1 - "GET /api/v1/messages/search HTTP/1.1" 200',
        ),
        (
            "uvicorn.error",
            '%s - "WebSocket %s" [accepted]',
            ("10.0.0.1:1", "/ws?token=secret"),
            '10.0.0.1:1 - "WebSocket /ws" [accepted]',
        ),
    ],
)
def test_uvicorn_request_lines_lose_their_query_string(name, message, arguments, expected):
    line = _line(_record(message, *arguments, name=name, color_message="\x1b[1mcoloured\x1b[0m"))

    assert line["message"] == expected
    assert "color_message" not in line
    assert "private" not in json.dumps(line) and "secret" not in json.dumps(line)


def test_configure_logging_routes_root_and_uvicorn_through_one_json_handler(restored_loggers):
    access = logging.getLogger("uvicorn.access")
    access.addHandler(logging.StreamHandler(io.StringIO()))
    access.propagate = False

    configure_logging("WARNING")
    configure_logging("DEBUG")

    root = logging.getLogger()
    json_handlers = [item for item in root.handlers if isinstance(item.formatter, JsonLogFormatter)]
    assert len(json_handlers) == 1
    assert json_handlers[0].stream is sys.stdout
    assert root.level == logging.DEBUG
    assert access.handlers == [] and access.propagate
    assert access.getEffectiveLevel() == logging.DEBUG


@pytest.mark.parametrize("name", ["uvicorn.error", "pymongo", "aio_pika", "aiormq", "urllib3"])
def test_loggers_that_print_payloads_never_go_below_info(restored_loggers, name):
    configure_logging("DEBUG")
    assert logging.getLogger(name).getEffectiveLevel() == logging.INFO
    assert logging.getLogger("uvicorn.access").getEffectiveLevel() == logging.DEBUG

    configure_logging("ERROR")
    assert logging.getLogger(name).getEffectiveLevel() == logging.ERROR


def test_configured_handler_writes_json_lines_to_stdout(restored_loggers, capsys):
    configure_logging("INFO")
    logger = logging.getLogger("app.test.output")

    logger.debug("hidden")
    with bound_request_id("kong-request-0002"):
        logger.info("Attachment %s uploaded", "a-1")

    lines = [json.loads(text) for text in capsys.readouterr().out.splitlines() if text]
    assert [line["message"] for line in lines] == ["Attachment a-1 uploaded"]
    assert lines[0]["request_id"] == "kong-request-0002"


def test_log_level_defaults_to_info_and_reads_the_environment(monkeypatch):
    monkeypatch.delenv("LOG_LEVEL", raising=False)
    assert LoggingSettings(_env_file=None).log_level == "INFO"

    for level in ("DEBUG", "INFO", "WARNING", "ERROR"):
        monkeypatch.setenv("LOG_LEVEL", level)
        assert LoggingSettings(_env_file=None).log_level == level


@pytest.mark.parametrize("invalid", ["TRACE", "info", "CRITICAL", "10"])
def test_unknown_log_level_fails_validation(monkeypatch, invalid):
    monkeypatch.setenv("LOG_LEVEL", invalid)

    with pytest.raises(ValidationError):
        LoggingSettings(_env_file=None)
