"""Write every log line of the Users process as one JSON object on standard output.

Discordia's backend services share one log shape so a request can be followed from
the Gateway through each service: ``timestamp``, ``level``, ``logger``, ``message``
and ``service`` are always present; ``request_id``, ``trace_id`` and ``span_id``
appear while a request or a trace span is active; ``exception`` holds a traceback.
Application code adds its own identifiers with ``extra={...}`` on the log call.

Users handles credentials, recovery links and second factors, so the rule for every
log call is: identifiers (UUIDs) and outcomes only. Never pass an email address, a
password, a token, a code, a recovery proof, an ``Authorization`` value or a request
body to a logger, in the message or in ``extra``. This module cannot enforce that for
arbitrary text; it removes the two leaks that do not depend on a call site, namely
the query string of access-log lines and third-party debug output (see
:func:`configure_logging`).
"""

import json
import logging
import re
import sys
from datetime import UTC, datetime

from opentelemetry import trace

from app.core.request_context import current_request_id

SERVICE_NAME = "users"
_HANDLER_NAME = "discordia-json-stdout"
_ACCESS_LOGGER = "uvicorn.access"
_UVICORN_LOGGERS = ("uvicorn", "uvicorn.error", _ACCESS_LOGGER)
_APPLICATION_LOGGER = "app"
_QUERY_STRING = re.compile(r"\?[^\s\"]*")
_SHARED_MEMBERS = frozenset(
    {
        "timestamp",
        "level",
        "logger",
        "message",
        "service",
        "request_id",
        "trace_id",
        "span_id",
        "exception",
    }
)
_STANDARD_RECORD_ATTRIBUTES = frozenset(vars(logging.makeLogRecord({}))) | {"message", "asctime"}


class JsonLogFormatter(logging.Formatter):
    """Render one record as a single-line JSON object with the shared member names.

    The request identifier and the active trace span are read when the record is
    formatted. That is correct only because the handler formats synchronously in the
    task or worker thread that logged; a queueing handler would need to copy them
    onto the record first.

    ``extra`` fields are emitted only for this service's own ``app.*`` loggers and
    can never replace a shared member, so a library cannot add unreviewed fields and
    a call site cannot forge ``request_id`` or ``service``. Values that JSON cannot
    represent, such as UUIDs, are written with ``str``.
    """

    def __init__(self, service: str = SERVICE_NAME) -> None:
        super().__init__()
        self._service = service

    def format(self, record: logging.LogRecord) -> str:
        message, fields = _message_and_fields(record)
        entry: dict[str, object] = {
            "timestamp": datetime.fromtimestamp(record.created, UTC)
            .isoformat(timespec="milliseconds")
            .replace("+00:00", "Z"),
            "level": record.levelname,
            "logger": record.name,
            "message": message,
            "service": self._service,
        }
        request_id = current_request_id()
        if request_id is not None:
            entry["request_id"] = request_id
        span_context = trace.get_current_span().get_span_context()
        if span_context.is_valid:
            entry["trace_id"] = trace.format_trace_id(span_context.trace_id)
            entry["span_id"] = trace.format_span_id(span_context.span_id)
        for name, value in fields.items():
            if name not in _SHARED_MEMBERS:
                entry[name] = value
        if record.exc_info:
            entry["exception"] = self.formatException(record.exc_info)
        return json.dumps(entry, default=str)


def _message_and_fields(record: logging.LogRecord) -> tuple[str, dict[str, object]]:
    """Return the text and structured fields of a record, without any query string.

    Uvicorn's access line contains the request target exactly as the client sent it.
    Users has routes whose query carries personal data (the staff account search
    takes an email or name prefix in ``q``), so the access line is rebuilt from its
    arguments with the path only, and the peer address is left out. If a future
    Uvicorn changes those arguments, the fallback still strips every query string
    from the rendered line instead of logging it.
    """
    if record.name == _ACCESS_LOGGER:
        arguments = record.args
        if isinstance(arguments, tuple) and len(arguments) == 5:
            _peer, method, target, _http_version, status_code = arguments
            path = str(target).split("?", 1)[0]
            return f"{method} {path} {status_code}", {
                "http_method": method,
                "http_path": path,
                "http_status": status_code,
            }
        return _QUERY_STRING.sub("", record.getMessage()), {}
    if record.name != _APPLICATION_LOGGER and not record.name.startswith("app."):
        # Uvicorn ends its unhandled-error message with a line break.
        return record.getMessage().rstrip(), {}
    return record.getMessage(), {
        name: value
        for name, value in vars(record).items()
        if name not in _STANDARD_RECORD_ATTRIBUTES
    }


def configure_logging(level: str) -> None:
    """Send this process's logs through :class:`JsonLogFormatter` at ``level``.

    Call once from the process entrypoint, after Uvicorn has installed its own
    handlers and before it serves. Uvicorn's loggers lose those handlers and
    propagate to the root handler, so server and access lines use the same shape.

    ``level`` applies to this service's own ``app.*`` loggers. Libraries stay at
    ``WARNING`` or above and Uvicorn at ``INFO`` or above even when ``level`` is
    ``DEBUG``: their debug output (broker frames, HTTP client traffic, multipart
    parsing) is not reviewed against the no-personal-data rule, so it must not be
    one environment variable away from the production log stream.

    Only the handler this function installed earlier is replaced; handlers added by
    a test runner or another tool are left alone.
    """
    severity = logging.getLevelNamesMapping()[level]
    handler = logging.StreamHandler(sys.stdout)
    handler.set_name(_HANDLER_NAME)
    handler.setFormatter(JsonLogFormatter())

    root = logging.getLogger()
    for installed in [h for h in root.handlers if h.get_name() == _HANDLER_NAME]:
        root.removeHandler(installed)
    root.addHandler(handler)
    root.setLevel(max(severity, logging.WARNING))
    logging.getLogger(_APPLICATION_LOGGER).setLevel(severity)
    for name in _UVICORN_LOGGERS:
        server_logger = logging.getLogger(name)
        server_logger.handlers.clear()
        server_logger.propagate = True
        server_logger.setLevel(max(severity, logging.INFO))
