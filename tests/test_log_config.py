"""Verify the JSON log contract, the configurable level and Uvicorn routing."""

import json
import logging
import re
from uuid import uuid4

import pytest
from opentelemetry import trace
from opentelemetry.sdk.trace import TracerProvider
from pydantic import ValidationError

from app.core.action_log import log_action
from app.core.config import Settings
from app.core.log_config import LogSettings, configure_logging
from app.core.request_context import bound_request_id

pytestmark = pytest.mark.usefixtures("restore_logging")


def lines(capsys) -> list[dict[str, object]]:
    """Parse captured standard output, proving every line is one JSON object."""
    return [json.loads(line) for line in capsys.readouterr().out.splitlines()]


def test_line_is_one_json_object_with_the_contract_members(capsys) -> None:
    configure_logging("INFO")
    logging.getLogger("app.sample").info("Sample %s", "written", extra={"server_id": "s-1"})

    (line,) = lines(capsys)

    assert list(line)[:5] == ["timestamp", "level", "logger", "message", "service"]
    assert re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z", line["timestamp"])
    assert line["level"] == "INFO"
    assert line["logger"] == "app.sample"
    assert line["message"] == "Sample written"
    assert line["service"] == "servers"
    assert line["server_id"] == "s-1"
    assert not {"request_id", "trace_id", "span_id", "exception"} & set(line)


def test_bound_request_and_active_span_are_added(capsys) -> None:
    configure_logging("INFO")
    tracer = TracerProvider().get_tracer("test")

    with bound_request_id("request-12345"), tracer.start_as_current_span("work") as span:
        logging.getLogger("app.sample").info("Correlated")
    logging.getLogger("app.sample").info("Uncorrelated")

    correlated, uncorrelated = lines(capsys)
    context = span.get_span_context()
    assert correlated["request_id"] == "request-12345"
    assert correlated["trace_id"] == trace.format_trace_id(context.trace_id)
    assert correlated["span_id"] == trace.format_span_id(context.span_id)
    assert not {"request_id", "trace_id", "span_id"} & set(uncorrelated)


def test_exception_is_one_member_and_unserializable_extra_is_stringified(capsys) -> None:
    configure_logging("INFO")
    identifier = uuid4()

    try:
        raise RuntimeError("storage failed")
    except RuntimeError:
        logging.getLogger("app.sample").exception("Failed", extra={"resource": identifier})

    (line,) = lines(capsys)
    assert line["level"] == "ERROR"
    assert line["exception"].startswith("Traceback")
    assert "RuntimeError: storage failed" in line["exception"]
    assert line["resource"] == str(identifier)


@pytest.mark.parametrize(
    ("level", "expected"),
    [
        ("DEBUG", ["debug", "info", "warning", "error"]),
        ("INFO", ["info", "warning", "error"]),
        ("WARNING", ["warning", "error"]),
        ("ERROR", ["error"]),
    ],
)
def test_level_selects_which_service_lines_are_written(capsys, level, expected) -> None:
    configure_logging(level)
    logger = logging.getLogger("app.sample")

    logger.debug("debug")
    logger.info("info")
    logger.warning("warning")
    logger.error("error")

    assert [line["message"] for line in lines(capsys)] == expected


def test_debug_does_not_enable_third_party_wire_logging(capsys) -> None:
    configure_logging("DEBUG")

    logging.getLogger("aiormq.connection").debug("frame")
    logging.getLogger("aiormq.connection").info("connected")

    assert [line["message"] for line in lines(capsys)] == ["connected"]


def test_reconfiguring_does_not_duplicate_lines(capsys) -> None:
    configure_logging("INFO")
    configure_logging("INFO")

    logging.getLogger("app.sample").info("once")

    assert len(lines(capsys)) == 1


def test_uvicorn_loggers_use_the_same_formatter_and_level(capsys) -> None:
    for name in ("uvicorn", "uvicorn.error", "uvicorn.access"):
        server_logger = logging.getLogger(name)
        server_logger.addHandler(logging.NullHandler())
        server_logger.propagate = False
        server_logger.setLevel(logging.INFO)
    configure_logging("WARNING")

    logging.getLogger("uvicorn.error").info("Started server process")
    logging.getLogger("uvicorn.error").warning("Invalid HTTP request received.")

    (line,) = lines(capsys)
    assert line["logger"] == "uvicorn.error"
    assert line["message"] == "Invalid HTTP request received."
    assert logging.getLogger("uvicorn.access").handlers == []


def test_access_line_keeps_the_path_and_drops_the_query_string(capsys) -> None:
    configure_logging("INFO")

    logging.getLogger("uvicorn.access").info(
        '%s - "%s %s HTTP/%s" %d',
        "10.0.0.7:41000",
        "GET",
        "/api/v1/servers/admin?q=private-search&limit=5",
        "1.1",
        200,
    )

    (line,) = lines(capsys)
    assert line["message"] == '10.0.0.7:41000 - "GET /api/v1/servers/admin HTTP/1.1" 200'
    assert "private-search" not in json.dumps(line)


def test_action_line_carries_identifiers_as_members_and_omits_missing_ones(capsys) -> None:
    configure_logging("INFO")
    server_id, actor = uuid4(), uuid4()

    log_action("Server created", server_id=server_id, actor_user_id=actor, role_id=None)

    (line,) = lines(capsys)
    assert line["logger"] == "app.actions"
    assert line["level"] == "INFO"
    assert line["message"] == "Server created"
    assert line["server_id"] == str(server_id)
    assert line["actor_user_id"] == str(actor)
    assert "role_id" not in line


def test_log_level_defaults_to_info_and_accepts_the_four_levels(monkeypatch) -> None:
    monkeypatch.delenv("LOG_LEVEL", raising=False)
    assert LogSettings().level == "INFO"
    for value in ("DEBUG", "INFO", "WARNING", "ERROR", " debug "):
        monkeypatch.setenv("LOG_LEVEL", value)
        assert LogSettings().level == value.strip().upper()
    monkeypatch.setenv("LOG_LEVEL", "")
    assert LogSettings().level == "INFO"


@pytest.mark.parametrize("value", ["TRACE", "WARN", "CRITICAL", "10"])
def test_unknown_log_level_fails_settings_validation(monkeypatch, settings, value) -> None:
    monkeypatch.setenv("LOG_LEVEL", value)

    with pytest.raises(ValidationError):
        LogSettings()
    with pytest.raises(ValidationError):
        Settings(_env_file=None, database=settings.database)


def test_application_settings_load_log_level_from_environment_and_env_file(
    monkeypatch, settings, tmp_path
) -> None:
    monkeypatch.setenv("LOG_LEVEL", "ERROR")
    assert Settings(_env_file=None, database=settings.database).log.level == "ERROR"

    monkeypatch.delenv("LOG_LEVEL")
    env_file = tmp_path / ".env"
    env_file.write_text("LOG_LEVEL=DEBUG\n", encoding="utf-8")
    assert Settings(_env_file=env_file, database=settings.database).log.level == "DEBUG"
