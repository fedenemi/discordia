"""Carry one request identifier from the Gateway through everything a request logs.

Kong's ``correlation-id`` plugin puts ``X-Request-ID`` on every request it proxies.
This module accepts that value, or creates one for traffic that did not come through
Kong, and keeps it in a context variable for as long as the request is being handled.
The JSON log formatter reads the variable, so a log line written anywhere below the
middleware names its request without each function passing the identifier along.

Users makes no call to another Discordia service and publishes events only from
background outbox workers, so there is no outbound request or in-request publish to
forward the identifier to. Outbox rows do not store it either; a request is tied to
its events through the event identifiers that both sides log.
"""

import re
from contextvars import ContextVar
from uuid import uuid4

from starlette.types import ASGIApp, Message, Receive, Scope, Send

REQUEST_ID_HEADER = "X-Request-ID"
_HEADER_NAME = REQUEST_ID_HEADER.lower().encode("ascii")
_ACCEPTED_REQUEST_ID = re.compile(r"[A-Za-z0-9._-]{8,128}")

_request_id: ContextVar[str | None] = ContextVar("discordia_request_id", default=None)


def current_request_id() -> str | None:
    """Return the identifier of the request being handled, or ``None`` outside one."""
    return _request_id.get()


def resolve_request_id(header_values: list[bytes]) -> str:
    """Accept exactly one well-formed caller identifier; otherwise create a UUID4.

    The value is written to every log line and echoed in a response header, and the
    backend port is reachable without Kong in local and Render deployments. Limiting
    it to a short token of letters, digits, dot, underscore and hyphen means a caller
    cannot inject line breaks, JSON, or kilobytes of text into the log stream. A
    repeated header is treated like a missing one because no single value is the
    caller's identifier.
    """
    if len(header_values) == 1:
        try:
            candidate = header_values[0].decode("ascii")
        except UnicodeDecodeError:
            candidate = ""
        if _ACCEPTED_REQUEST_ID.fullmatch(candidate):
            return candidate
    return str(uuid4())


class RequestIdMiddleware:
    """Bind the request identifier for one HTTP request and return it to the caller.

    This is a plain ASGI middleware, registered last so it runs before the Gateway
    and internal-service credential checks: their rejections are then correlated and
    carry the response header too.

    The identifier is cleared when the application returns normally. It is left
    bound when the application raises, on purpose: the server reports an unhandled
    error only after the exception has left every middleware, and that report is the
    line an operator most needs to match to a request. Leaving the value does not
    leak into another request, because the server runs each request in its own task
    with its own copy of the context, and every new request binds a fresh value
    before doing any work.

    Starlette answers an unhandled exception from outside every registered
    middleware, so that generic 500 response does not pass through this one and
    carries no header from Users; Kong still adds its own copy for Gateway traffic.

    Users serves no WebSocket route, so only HTTP requests are bound.
    """

    def __init__(self, app: ASGIApp) -> None:
        self._app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self._app(scope, receive, send)
            return

        request_id = resolve_request_id(
            [value for name, value in scope["headers"] if name.lower() == _HEADER_NAME]
        )

        async def send_with_request_id(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = [
                    (name, value)
                    for name, value in message.get("headers", [])
                    if name.lower() != _HEADER_NAME
                ]
                headers.append((_HEADER_NAME, request_id.encode("ascii")))
                message = {**message, "headers": headers}
            await send(message)

        token = _request_id.set(request_id)
        # No ``finally``: an exception must skip the reset (see the class docstring).
        await self._app(scope, receive, send_with_request_id)
        _request_id.reset(token)
