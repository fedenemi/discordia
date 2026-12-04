"""Write every log line of the process as one JSON object on standard output.

The container platform collects standard output, so one self-describing JSON
object per line is what makes lines searchable by level, logger, request or
trace. The same member names are used by every Discordia backend service:
``timestamp``, ``level``, ``logger``, ``message`` and ``service``, plus
``request_id``, ``trace_id`` and ``span_id`` when one is bound and ``exception``
for a traceback. Fields passed through ``extra=`` become additional members.

Uvicorn installs its own text handlers before it imports the application.
:func:`configure_logging` removes them and lets those loggers propagate to the
single root handler, so server, access and framework lines share this format and
the configured level.

Nothing here decides what is safe to log. Callers must pass identifiers and
outcomes only; this module adds no request bodies, headers or credentials.
"""

import json
import logging
import sys
from datetime import UTC, datetime
from typing import Literal, TextIO

from opentelemetry import trace
from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from app.core.request_context import current_request_id

LogLevel = Literal["DEBUG", "INFO", "WARNING", "ERROR"]

_RECORD_ATTRIBUTES = frozenset(logging.makeLogRecord({}).__dict__) | {"message", "asctime"}
_UVICORN_LOGGERS = ("uvicorn", "uvicorn.error", "uvicorn.access")


class LogSettings(BaseSettings):
    """Validate ``LOG_LEVEL`` at startup instead of failing on the first log call.

    The four accepted values are the levels the project defines: Error for a
    failure that prevents the function, Warning for an anomaly that does not,
    Info for an action started by a user or the system, and Debug for technical
    context. An unknown value is a configuration error and stops startup; a
    blank value is the default, as for a variable the deployment leaves empty.
    """

    model_config = SettingsConfigDict(env_prefix="LOG_", extra="ignore")

    level: LogLevel = "INFO"

    @field_validator("level", mode="before")
    @classmethod
    def level_is_case_insensitive(cls, value: object) -> object:
        return (value.strip().upper() or "INFO") if isinstance(value, str) else value


class JsonLogFormatter(logging.Formatter):
    """Render one record as a single-line JSON object with correlation members.

    The request identifier and the active span are read when the record is
    formatted, which happens synchronously inside the logging call, so they
    describe the work that produced the line. Unserializable ``extra`` values
    are written with ``str`` rather than failing the log call.
    """

    def __init__(self, service: str) -> None:
        super().__init__()
        self._service = service

    def format(self, record: logging.LogRecord) -> str:
        timestamp = datetime.fromtimestamp(record.created, UTC).isoformat(timespec="milliseconds")
        payload: dict[str, object] = {
            "timestamp": timestamp.replace("+00:00", "Z"),
            "level": record.levelname,
            "logger": record.name,
            "message": record.getMessage(),
            "service": self._service,
        }
        request_id = current_request_id()
        if request_id is not None:
            payload["request_id"] = request_id
        span_context = trace.get_current_span().get_span_context()
        if span_context.is_valid:
            payload["trace_id"] = trace.format_trace_id(span_context.trace_id)
            payload["span_id"] = trace.format_span_id(span_context.span_id)
        for name, value in record.__dict__.items():
            if name not in _RECORD_ATTRIBUTES and name not in payload:
                payload[name] = value
        if record.exc_info:
            payload["exception"] = self.formatException(record.exc_info)
        return json.dumps(payload, default=str)


class _StdoutHandler(logging.StreamHandler):
    """Write to whatever ``sys.stdout`` is when the record is emitted.

    A stream captured at construction goes stale when standard output is
    replaced after startup, as test runners do; resolving it per record keeps
    one process-wide handler valid for the lifetime of the interpreter.
    """

    def __init__(self) -> None:
        logging.Handler.__init__(self)

    @property
    def stream(self) -> TextIO:
        return sys.stdout


class _AccessPathFilter(logging.Filter):
    """Drop the query string from Uvicorn's access line before it is formatted.

    Query strings carry search text typed by users (member and server lookups),
    which must not reach the logs. The path keeps the resource identifiers that
    make the line useful. Records with an unexpected shape pass through intact.
    """

    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.args, tuple) and len(record.args) == 5:
            client, method, target, version, status = record.args
            record.args = (client, method, str(target).partition("?")[0], version, status)
        return True


_handler = _StdoutHandler()
_access_path_filter = _AccessPathFilter()


def configure_logging(level: LogLevel, service: str = "servers") -> None:
    """Route all loggers through the JSON handler at the configured level.

    Safe to call more than once: the application factory calls it before the
    server starts handling requests, and the lifespan calls it again once the
    complete settings (including a local ``.env``) are loaded. Handlers installed
    by others on the root logger are left alone.

    ``DEBUG`` applies to this service's ``app`` loggers only. Third-party
    libraries stay at ``INFO`` because their debug output is wire-level detail
    (frames, connection parameters) that this service cannot vouch for as free
    of payloads or credentials.
    """
    _handler.setFormatter(JsonLogFormatter(service))
    root = logging.getLogger()
    if _handler not in root.handlers:
        root.addHandler(_handler)
    numeric_level = logging.getLevelNamesMapping()[level]
    root.setLevel(max(numeric_level, logging.INFO))
    logging.getLogger("app").setLevel(numeric_level)
    for name in _UVICORN_LOGGERS:
        uvicorn_logger = logging.getLogger(name)
        uvicorn_logger.handlers.clear()
        uvicorn_logger.propagate = True
        uvicorn_logger.setLevel(logging.NOTSET)
    logging.getLogger("uvicorn.access").addFilter(_access_path_filter)
