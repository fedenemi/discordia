"""Carry one request identifier through everything a request causes.

Kong assigns ``X-Request-ID`` to every proxied request and echoes it to the
client. Binding that value here lets the log formatter attach it to every line
written while the request is handled, and lets outbound adapters forward it, so
one identifier follows a user action across Discordia services. Callers that do
not pass through Kong (another service, a health probe, a developer) may omit
the header, so an identifier is generated rather than leaving their lines
uncorrelated.

The value is stored in a context variable, not on the request object, because
log calls happen in services and adapters that never see the request. asyncio
copies the context into every task and worker thread started while handling the
request, and the binding is reset when handling ends, so an identifier cannot
leak into another request served by the same process.
"""

import logging
import re
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from uuid import uuid4

from starlette.datastructures import Headers, MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

logger = logging.getLogger(__name__)

REQUEST_ID_HEADER = "X-Request-ID"
_ACCEPTED_REQUEST_ID = re.compile(r"[A-Za-z0-9._-]{8,128}")
_request_id: ContextVar[str | None] = ContextVar("discordia_request_id", default=None)


def current_request_id() -> str | None:
    """Return the identifier bound to the running request or consumed message."""
    return _request_id.get()


def accepted_request_id(candidate: str | None) -> str | None:
    """Return a caller-supplied identifier only when it is safe to log and forward.

    The header is untrusted input that ends up in log lines, response headers and
    outbound requests. Restricting it to a short token of unreserved characters
    rules out header or log injection and unbounded values; anything else is
    treated as absent instead of being repaired.
    """
    if candidate is not None and _ACCEPTED_REQUEST_ID.fullmatch(candidate) is not None:
        return candidate
    return None


@contextmanager
def bound_request_id(request_id: str | None) -> Iterator[None]:
    """Bind an identifier for one unit of work and always restore the previous one.

    ``None`` is accepted so a consumer can wrap a message that carries no
    correlation identifier without a separate code path.
    """
    token = _request_id.set(request_id)
    try:
        yield
    finally:
        _request_id.reset(token)


class RequestIdMiddleware:
    """Bind, echo and log the request identifier around the whole HTTP exchange.

    Installed as the outermost application middleware, so rejections produced by
    inner middleware (for example a missing Gateway credential) carry the header
    as well. It is a plain ASGI middleware: the identifier is bound in the task
    that runs the rest of the stack, which keeps it visible to the access line
    Uvicorn writes when the response starts.

    An unhandled error is logged here because this is the last point where the
    identifier is still bound; Starlette's error middleware answers 500 and the
    server logs the same traceback afterwards without it. The error is re-raised
    unchanged, so response behavior is not altered. That 500 is written outside
    this middleware and therefore carries no ``X-Request-ID`` of its own; Kong
    still echoes its identifier to the client.
    """

    def __init__(self, app: ASGIApp) -> None:
        self._app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self._app(scope, receive, send)
            return

        supplied = Headers(scope=scope).get(REQUEST_ID_HEADER)
        request_id = accepted_request_id(supplied) or str(uuid4())

        async def send_with_request_id(message: Message) -> None:
            if message["type"] == "http.response.start":
                MutableHeaders(scope=message)[REQUEST_ID_HEADER] = request_id
            await send(message)

        with bound_request_id(request_id):
            try:
                await self._app(scope, receive, send_with_request_id)
            except Exception:
                logger.exception(
                    "Unhandled error method=%s path=%s", scope["method"], scope["path"]
                )
                raise
