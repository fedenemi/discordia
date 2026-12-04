"""Carry one request id through log lines, internal calls and broker messages.

Kong assigns ``X-Request-ID`` to every proxied request and WebSocket handshake.
The id lives in a context variable, so everything awaited by the request, and
every task that request starts, sees it without passing it through signatures.
Shared long-lived tasks must therefore be started with an empty context; a
per-channel listener created by one connection would otherwise keep labelling
other users' deliveries with that connection's id.
"""

import asyncio
import re
from collections.abc import Awaitable, Callable, Coroutine, Iterator
from contextlib import contextmanager
from contextvars import Context, ContextVar
from functools import wraps
from typing import Any
from uuid import uuid4

from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

REQUEST_ID_HEADER = "X-Request-ID"
_SANE_REQUEST_ID = re.compile(r"[A-Za-z0-9._-]{8,128}")
_RESPONSE_STARTS = frozenset(
    {"http.response.start", "websocket.accept", "websocket.http.response.start"}
)
_request_id: ContextVar[str | None] = ContextVar("discordia_request_id", default=None)


def current_request_id() -> str | None:
    """Return the id bound to the running request, connection or delivery."""
    return _request_id.get()


def accepted_request_id(candidate: object) -> str | None:
    """Return a received id only when it is a short, log-safe token.

    The value is written to every log line and forwarded to other services, so
    anything else (a missing header, an oversized value, control characters) is
    treated as absent rather than cleaned up.
    """
    if isinstance(candidate, str) and _SANE_REQUEST_ID.fullmatch(candidate):
        return candidate
    return None


def bind_request_id(request_id: str | None) -> None:
    """Replace the id of the running task until the task ends or binds again.

    Used where one task handles many deliveries in turn and nothing else shares
    its context. Request handling uses the scoped forms below instead.
    """
    _request_id.set(request_id)


@contextmanager
def bound_request_id(request_id: str | None) -> Iterator[None]:
    """Bind an id for one block and restore the previous value afterwards."""
    token = _request_id.set(request_id)
    try:
        yield
    finally:
        _request_id.reset(token)


def request_id_headers() -> dict[str, str]:
    """Return the header that forwards the current id, or nothing outside a request."""
    request_id = _request_id.get()
    return {REQUEST_ID_HEADER: request_id} if request_id else {}


def start_shared_task[T](work: Coroutine[Any, Any, T]) -> asyncio.Task[T]:
    """Start a task that outlives the request or connection that creates it.

    The task runs in an empty context, so it inherits neither that request's id
    nor its active trace span. Use it for per-channel, per-user and per-room
    listeners; tasks that belong to one socket keep the default behaviour.
    """
    return asyncio.create_task(work, context=Context())


def correlated[**P, R](
    handler: Callable[P, Awaitable[R]],
) -> Callable[P, Awaitable[R]]:
    """Bind a consumed message's AMQP ``correlation_id`` while its handler runs.

    The decorated method receives the incoming message as its last positional
    argument. Publishers set the property only for events published inside a
    request, so most deliveries bind nothing and log without a request id.
    """

    @wraps(handler)
    async def bound(*args: P.args, **kwargs: P.kwargs) -> R:
        message: Any = args[-1]
        with bound_request_id(accepted_request_id(getattr(message, "correlation_id", None))):
            return await handler(*args, **kwargs)

    return bound


class RequestIdMiddleware:
    """Bind the request id for one HTTP request or one whole WebSocket connection.

    A received id is kept so Kong, this service and the services it calls log
    the same value; without a usable one a UUID4 is generated. The id is echoed
    in ``X-Request-ID`` on the HTTP response and on the WebSocket handshake
    response. For a WebSocket the binding lasts until the connection handler
    returns, which is what puts the handshake's id on every line of the session.
    """

    def __init__(self, app: ASGIApp) -> None:
        self._app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] not in {"http", "websocket"}:
            await self._app(scope, receive, send)
            return
        request_id = _received_request_id(scope) or str(uuid4())

        async def send_with_request_id(message: Message) -> None:
            if message["type"] in _RESPONSE_STARTS:
                message.setdefault("headers", [])
                MutableHeaders(scope=message)[REQUEST_ID_HEADER] = request_id
            await send(message)

        with bound_request_id(request_id):
            await self._app(scope, receive, send_with_request_id)


def _received_request_id(scope: Scope) -> str | None:
    """Read the first ``X-Request-ID`` header of an ASGI scope when it is usable."""
    wanted = REQUEST_ID_HEADER.lower().encode("ascii")
    for name, value in scope["headers"]:
        if name.lower() == wanted:
            return accepted_request_id(value.decode("latin-1"))
    return None
