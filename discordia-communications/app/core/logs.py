"""Write every log record as one JSON line on stdout with request and trace ids.

The format is shared by the four Discordia backends so a request can be followed
across them: ``timestamp``, ``level``, ``logger``, ``message`` and ``service``
are always present; ``request_id``, ``trace_id`` and ``span_id`` appear while a
request or span is active; ``exception`` carries a traceback. Fields passed with
``extra=`` are added as further members.
"""

import json
import logging
import sys
from datetime import UTC, datetime

from opentelemetry import trace

from app.core.request_context import current_request_id

SERVICE = "communications"
_UVICORN_LOGGERS = ("uvicorn", "uvicorn.error", "uvicorn.access")
# These loggers write payloads at DEBUG: stored documents, broker message bodies,
# signed URLs and, for Uvicorn's protocol logger, WebSocket frames and handshake headers.
_PAYLOAD_LOGGERS = ("uvicorn.error", "pymongo", "aio_pika", "aiormq", "httpcore", "urllib3")
_RECORD_FIELDS = frozenset(vars(logging.LogRecord("", 0, "", 0, "", (), None))) | {
    "message",
    "asctime",
    "color_message",
}


class JsonLogFormatter(logging.Formatter):
    """Render one record as a single-line JSON object in the shared member order."""

    def format(self, record: logging.LogRecord) -> str:
        entry: dict[str, object] = {
            "timestamp": datetime.fromtimestamp(record.created, UTC)
            .isoformat(timespec="milliseconds")
            .replace("+00:00", "Z"),
            "level": record.levelname,
            "logger": record.name,
            "message": _message(record),
            "service": SERVICE,
        }
        request_id = current_request_id()
        if request_id:
            entry["request_id"] = request_id
        span = trace.get_current_span().get_span_context()
        if span.is_valid:
            entry["trace_id"] = format(span.trace_id, "032x")
            entry["span_id"] = format(span.span_id, "016x")
        for key, value in vars(record).items():
            if key not in _RECORD_FIELDS:
                entry.setdefault(key, value)
        if record.exc_info:
            entry["exception"] = self.formatException(record.exc_info)
        if record.stack_info:
            entry["stack"] = record.stack_info
        return json.dumps(entry, default=str, ensure_ascii=False)


def _message(record: logging.LogRecord) -> str:
    """Format the message, dropping query strings from Uvicorn's request lines.

    Uvicorn logs the full request target for every HTTP request and WebSocket
    handshake. Query strings here can hold message search text, so only the path
    is kept; the route and status still identify the request.
    """
    if record.name.startswith("uvicorn") and isinstance(record.args, tuple):
        arguments = tuple(
            value.split("?", 1)[0] if isinstance(value, str) else value for value in record.args
        )
        return str(record.msg) % arguments
    return record.getMessage()


def configure_logging(level: str) -> None:
    """Send the root and Uvicorn loggers through one JSON handler on stdout.

    Uvicorn installs its own handlers before it imports the application, so they
    are removed and its loggers propagate to the root handler; their level then
    follows ``LOG_LEVEL`` too. The driver loggers and Uvicorn's protocol logger
    never go below INFO because their DEBUG output contains stored documents,
    message bodies, WebSocket frames and request headers, which must not be
    logged. Calling this again only applies the new level.
    """
    root = logging.getLogger()
    if not any(isinstance(handler.formatter, JsonLogFormatter) for handler in root.handlers):
        handler = logging.StreamHandler(sys.stdout)
        handler.setFormatter(JsonLogFormatter())
        root.addHandler(handler)
    root.setLevel(level)
    for name in _UVICORN_LOGGERS:
        uvicorn_logger = logging.getLogger(name)
        uvicorn_logger.handlers.clear()
        uvicorn_logger.propagate = True
        uvicorn_logger.setLevel(logging.NOTSET)
    for name in _PAYLOAD_LOGGERS:
        logging.getLogger(name).setLevel(max(logging.INFO, root.level))
