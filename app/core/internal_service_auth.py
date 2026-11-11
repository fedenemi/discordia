"""Authenticate the internal HTTP contract before its route can reach persistence."""

from hmac import compare_digest

from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core.config import InternalServiceIngressSettings

CHANNEL_SEQUENCE_VALIDATION_PATH = "/internal/v1/channel-sequence-validations"
MESSAGE_REPORT_TARGET_DECISION_PATH = "/internal/v1/message-report-target-decisions"
INTERNAL_SERVICE_PATHS = frozenset(
    {
        CHANNEL_SEQUENCE_VALIDATION_PATH,
        MESSAGE_REPORT_TARGET_DECISION_PATH,
    }
)


class InternalServiceAuthMiddleware:
    """Require the configured internal credential before request parsing or database work.

    Exact message metadata endpoints are internal service boundaries, not public
    Gateway traffic, so they use the shared service credential and header independently
    from ``GATEWAY_SERVICE_CREDENTIAL``. Empty configuration fails closed in every
    environment; constant-time comparison protects against value timing guesses.
    """

    def __init__(
        self,
        app: ASGIApp,
        *,
        settings: InternalServiceIngressSettings | None = None,
        protected_paths: frozenset[str] = INTERNAL_SERVICE_PATHS,
    ) -> None:
        self._app = app
        self._settings = settings
        self._protected_paths = protected_paths

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope["path"] not in self._protected_paths:
            await self._app(scope, receive, send)
            return

        settings = self._settings
        if settings is None:
            application = scope.get("app")
            runtime_settings = getattr(getattr(application, "state", None), "settings", None)
            settings = getattr(runtime_settings, "internal_service", None)

        expected = settings.credential.get_secret_value() if settings is not None else ""
        if expected and self._has_valid_credential(scope, expected, settings):
            await self._app(scope, receive, send)
            return

        await self._reject_http(send)

    def _has_valid_credential(
        self,
        scope: Scope,
        expected: str,
        settings: InternalServiceIngressSettings,
    ) -> bool:
        wanted = settings.auth_header.casefold().encode("ascii")
        expected_bytes = expected.encode("utf-8")
        return any(
            name.lower() == wanted and compare_digest(value, expected_bytes)
            for name, value in scope["headers"]
        )

    @staticmethod
    async def _reject_http(send: Send) -> None:
        body = b'{"detail":"Service authentication required"}'
        start: Message = {
            "type": "http.response.start",
            "status": 401,
            "headers": [
                (b"content-type", b"application/json"),
                (b"cache-control", b"no-store"),
                (b"content-length", str(len(body)).encode("ascii")),
            ],
        }
        await send(start)
        await send({"type": "http.response.body", "body": body})
