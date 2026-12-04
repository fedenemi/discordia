import json
import logging
import sys
from collections.abc import Iterator
from uuid import UUID

import pytest
from opentelemetry.sdk.trace import TracerProvider
from pydantic import ValidationError

from app.core import logs
from app.core.config import LoggingSettings, TelemetrySettings
from app.core.logs import JsonLogFormatter, configure_logging
from app.core.request_context import _request_id

SHARED_MEMBERS = ["timestamp", "level", "logger", "message", "service"]
MANAGED_LOGGERS = ("", "app", "uvicorn", "uvicorn.error", "uvicorn.access")


def record(name: str = "app.sample", message: str = "Something happened", **extra) -> dict:
    """Format one record the way the installed handler would and parse the line."""
    log_record = logging.getLogger(name).makeRecord(
        name, logging.INFO, __file__, 1, message, (), None, extra=extra or None
    )
    line = JsonLogFormatter().format(log_record)
    assert "\n" not in line
    return json.loads(line)


@pytest.fixture
def restored_logging() -> Iterator[None]:
    """Undo ``configure_logging`` so process-wide state never leaks into other tests."""
    saved = {
        name: (logger.handlers[:], logger.level, logger.propagate)
        for name in MANAGED_LOGGERS
        for logger in [logging.getLogger(name)]
    }
    yield
    for name, (handlers, level, propagate) in saved.items():
        logger = logging.getLogger(name)
        logger.handlers[:] = handlers
        logger.setLevel(level)
        logger.propagate = propagate


def test_a_line_is_one_json_object_with_the_shared_members_first() -> None:
    entry = record()

    assert list(entry) == SHARED_MEMBERS
    assert entry["level"] == "INFO"
    assert entry["logger"] == "app.sample"
    assert entry["message"] == "Something happened"
    assert entry["service"] == "users"
    assert entry["timestamp"].endswith("Z")
    assert len(entry["timestamp"]) == len("2026-12-04T12:00:00.123Z")


def test_request_id_is_written_only_while_a_request_is_bound() -> None:
    assert "request_id" not in record()

    token = _request_id.set("request-1234")
    try:
        assert record()["request_id"] == "request-1234"
    finally:
        _request_id.reset(token)


def test_trace_and_span_ids_are_written_inside_a_span_only() -> None:
    assert "trace_id" not in record()

    tracer = TracerProvider().get_tracer("test")
    with tracer.start_as_current_span("operation") as span:
        entry = record()

    context = span.get_span_context()
    assert entry["trace_id"] == f"{context.trace_id:032x}"
    assert entry["span_id"] == f"{context.span_id:016x}"


def test_application_extra_fields_are_written_and_cannot_replace_shared_members() -> None:
    user_id = UUID("00000000-0000-4000-8000-000000000001")

    entry = record(user_id=user_id, reason="throttled", service="forged", request_id="forged")

    assert entry["user_id"] == str(user_id)
    assert entry["reason"] == "throttled"
    assert entry["service"] == "users"
    assert "request_id" not in entry


def test_extra_fields_of_library_loggers_are_not_written() -> None:
    entry = record("aio_pika.connection", "Connected", url="amqp://user:secret@broker/")

    assert list(entry) == SHARED_MEMBERS


def test_server_message_loses_its_trailing_line_break() -> None:
    assert record("uvicorn.error", "Exception in ASGI application\n")["message"] == (
        "Exception in ASGI application"
    )


def test_an_exception_is_written_as_one_member_on_the_same_line() -> None:
    try:
        raise RuntimeError("database unavailable")
    except RuntimeError:
        log_record = logging.getLogger("app.sample").makeRecord(
            "app.sample", logging.ERROR, __file__, 1, "Request failed", (), sys.exc_info()
        )

    line = JsonLogFormatter().format(log_record)

    assert "\n" not in line
    entry = json.loads(line)
    assert entry["level"] == "ERROR"
    assert "RuntimeError: database unavailable" in entry["exception"]


def test_access_line_drops_the_query_string_and_the_peer_address() -> None:
    target = "/api/v1/users/admin/users?q=someone%40example.com&limit=20"
    access = logging.getLogger("uvicorn.access").makeRecord(
        "uvicorn.access",
        logging.INFO,
        __file__,
        1,
        '%s - "%s %s HTTP/%s" %d',
        ("203.0.113.9:51234", "GET", target, "1.1", 200),
        None,
    )

    line = JsonLogFormatter().format(access)

    assert "someone" not in line
    assert "203.0.113.9" not in line
    entry = json.loads(line)
    assert entry["message"] == "GET /api/v1/users/admin/users 200"
    assert entry["http_method"] == "GET"
    assert entry["http_path"] == "/api/v1/users/admin/users"
    assert entry["http_status"] == 200


def test_access_line_with_unknown_arguments_still_drops_the_query_string() -> None:
    access = logging.getLogger("uvicorn.access").makeRecord(
        "uvicorn.access",
        logging.INFO,
        __file__,
        1,
        '"%s %s" %d',
        ("GET", "/api/v1/users/admin/users?q=someone%40example.com", 200),
        None,
    )

    entry = json.loads(JsonLogFormatter().format(access))

    assert entry["message"] == '"GET /api/v1/users/admin/users" 200'


@pytest.mark.parametrize(
    ("level", "application", "library", "server"),
    [
        ("DEBUG", logging.DEBUG, logging.WARNING, logging.INFO),
        ("INFO", logging.INFO, logging.WARNING, logging.INFO),
        ("WARNING", logging.WARNING, logging.WARNING, logging.WARNING),
        ("ERROR", logging.ERROR, logging.ERROR, logging.ERROR),
    ],
)
def test_level_applies_to_application_loggers_and_never_opens_library_debug(
    restored_logging: None, level: str, application: int, library: int, server: int
) -> None:
    configure_logging(level)

    assert logging.getLogger("app.modules.identity").getEffectiveLevel() == application
    assert logging.getLogger("aio_pika").getEffectiveLevel() == library
    assert logging.getLogger("uvicorn.access").getEffectiveLevel() == server


def test_configured_process_writes_application_and_server_lines_as_json_on_stdout(
    restored_logging: None, capsys: pytest.CaptureFixture[str]
) -> None:
    logging.getLogger("uvicorn.error").addHandler(logging.StreamHandler(sys.stderr))

    configure_logging("INFO")
    logging.getLogger("app.sample").info("Account registered", extra={"user_id": "u-1"})
    logging.getLogger("app.sample").debug("Not written at INFO")
    logging.getLogger("uvicorn.error").info("Application startup complete.")

    captured = capsys.readouterr()
    assert captured.err == ""
    entries = [json.loads(line) for line in captured.out.splitlines()]
    assert [(entry["logger"], entry["message"]) for entry in entries] == [
        ("app.sample", "Account registered"),
        ("uvicorn.error", "Application startup complete."),
    ]
    assert entries[0]["user_id"] == "u-1"


def test_configuring_twice_keeps_one_handler_and_other_tools_handlers(
    restored_logging: None,
) -> None:
    foreign = logging.NullHandler()
    logging.getLogger().addHandler(foreign)

    configure_logging("INFO")
    configure_logging("DEBUG")

    handlers = logging.getLogger().handlers
    assert foreign in handlers
    assert [h.get_name() for h in handlers].count(logs._HANDLER_NAME) == 1


def test_log_level_defaults_to_info_and_ignores_case_and_blank_values(monkeypatch) -> None:
    monkeypatch.delenv("LOG_LEVEL", raising=False)
    assert LoggingSettings(_env_file=None).level == "INFO"

    monkeypatch.setenv("LOG_LEVEL", " debug ")
    assert LoggingSettings(_env_file=None).level == "DEBUG"

    monkeypatch.setenv("LOG_LEVEL", "")
    assert LoggingSettings(_env_file=None).level == "INFO"


@pytest.mark.parametrize("value", ["TRACE", "CRITICAL", "verbose", "10"])
def test_unknown_log_level_fails_validation(monkeypatch, value: str) -> None:
    monkeypatch.setenv("LOG_LEVEL", value)

    with pytest.raises(ValidationError):
        LoggingSettings(_env_file=None)


def test_tracing_is_enabled_only_by_a_non_blank_otlp_endpoint(monkeypatch) -> None:
    monkeypatch.delenv("OTEL_EXPORTER_OTLP_ENDPOINT", raising=False)
    monkeypatch.delenv("OTEL_SERVICE_NAME", raising=False)
    assert TelemetrySettings().enabled is False
    assert TelemetrySettings().service_name == "discordia-users"

    monkeypatch.setenv("OTEL_EXPORTER_OTLP_ENDPOINT", "   ")
    monkeypatch.setenv("OTEL_SERVICE_NAME", "   ")
    assert TelemetrySettings().enabled is False
    assert TelemetrySettings().service_name == "discordia-users"

    monkeypatch.setenv("OTEL_EXPORTER_OTLP_ENDPOINT", "http://collector.test:4318")
    monkeypatch.setenv("OTEL_SERVICE_NAME", "discordia-users-staging")
    configured = TelemetrySettings()
    assert configured.enabled is True
    assert configured.service_name == "discordia-users-staging"
