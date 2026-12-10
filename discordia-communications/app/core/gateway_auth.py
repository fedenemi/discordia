"""Authenticate HTTP and WebSocket traffic forwarded by the API Gateway."""

from hmac import compare_digest

from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core.config import GatewayIngressSettings


class GatewayServiceAuthMiddleware:
    """Reject protected traffic that did not arrive through Kong."""

    def __init__(
        self,
        app: ASGIApp,
        *,
        settings: GatewayIngressSettings,
        protected_prefixes: tuple[str, ...],
    ) -> None:
        self._app = app
        self._settings = settings
        self._protected_prefixes = protected_prefixes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] not in {"http", "websocket"} or not self._is_protected(scope["path"]):
            await self._app(scope, receive, send)
            return

        expected = self._settings.service_credential.get_secret_value()
        if not expected or self._has_valid_credential(scope, self._settings.header_name, expected):
            await self._app(scope, receive, send)
            return

        if scope["type"] == "websocket":
            await send(
                {
                    "type": "websocket.close",
                    "code": 1008,
                    "reason": "Gateway authentication required",
                }
            )
            return
        await self._reject_http(send)

    def _is_protected(self, path: str) -> bool:
        return any(path.startswith(prefix) for prefix in self._protected_prefixes)

    @staticmethod
    def _has_valid_credential(scope: Scope, header_name: str, expected: str) -> bool:
        wanted = header_name.casefold().encode("ascii")
        return any(
            name.lower() == wanted and compare_digest(value, expected.encode("utf-8"))
            for name, value in scope["headers"]
        )

    @staticmethod
    async def _reject_http(send: Send) -> None:
        body = b'{"code":"invalid_gateway","message":"Request must use the API Gateway."}'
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
