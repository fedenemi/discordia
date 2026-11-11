"""Authenticate Gateway ingress, internal service calls, and trusted identity.

Render free-tier backends remain publicly addressable, so network reachability
cannot prove that a request passed through Kong. This ASGI middleware requires a
runtime-only shared credential on public Users routes and on the Gateway's
current-session validation call. A separate credential protects private service
policy calls. Health probes stay credential-free.
"""

from hmac import compare_digest
from uuid import UUID

from fastapi import HTTPException, Request, status
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core.config import GatewayIngressSettings, InternalServiceSettings


def get_authenticated_user_id(request: Request) -> UUID:
    """Return the one current identity that Gateway authenticated for this request.

    Gateway removes client-provided identity headers after current-session validation,
    then injects its authoritative user ID. Users still validates the exact single
    canonical UUID because a missing or ambiguous identity must not select an account.
    The ingress credential middleware protects public deployments; re-validating a JWT
    here would duplicate Gateway work and could bypass current revocation state.
    """
    values = request.headers.getlist("X-Discordia-User-Id")
    try:
        if len(values) != 1:
            raise ValueError
        user_id = UUID(values[0])
        if str(user_id) != values[0]:
            raise ValueError
        return user_id
    except ValueError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required.",
            headers={"Cache-Control": "no-store"},
        ) from None


class GatewayServiceAuthMiddleware:
    """Reject protected HTTP traffic that did not arrive through the Gateway."""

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
        if scope["type"] != "http" or not self._is_protected(scope["path"]):
            await self._app(scope, receive, send)
            return

        expected = self._settings.service_credential.get_secret_value()
        if not expected or _has_valid_credential(scope, self._settings.header_name, expected):
            await self._app(scope, receive, send)
            return

        await _reject(
            send,
            code="invalid_gateway",
            message="Request must use the API Gateway.",
        )

    def _is_protected(self, path: str) -> bool:
        return any(path.startswith(prefix) for prefix in self._protected_prefixes)


class InternalServiceAuthMiddleware:
    """Reject private policy traffic without the configured service credential."""

    def __init__(
        self,
        app: ASGIApp,
        *,
        settings: InternalServiceSettings,
        protected_prefixes: tuple[str, ...],
    ) -> None:
        self._app = app
        self._settings = settings
        self._protected_prefixes = protected_prefixes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or not any(
            scope["path"].startswith(prefix) for prefix in self._protected_prefixes
        ):
            await self._app(scope, receive, send)
            return

        expected = self._settings.credential.get_secret_value()
        # Recipient discovery has no local unauthenticated mode: Communications
        # must configure the shared service credential before initiating DMs.
        if not expected and scope["path"].startswith(
            ("/internal/v1/account-existence", "/internal/v1/activity-preferences")
        ):
            await _reject(
                send, code="invalid_service", message="Internal service authentication required."
            )
            return
        if not expected or _has_valid_credential(scope, self._settings.auth_header, expected):
            await self._app(scope, receive, send)
            return

        await _reject(
            send,
            code="invalid_service",
            message="Internal service authentication required.",
        )


def _has_valid_credential(scope: Scope, header_name: str, expected: str) -> bool:
    """Require exactly one credential and avoid timing-sensitive string equality."""
    wanted = header_name.casefold().encode("ascii")
    values = [value for name, value in scope["headers"] if name.lower() == wanted]
    return len(values) == 1 and compare_digest(values[0], expected.encode("utf-8"))


async def _reject(send: Send, *, code: str, message: str) -> None:
    """Return one non-cacheable JSON rejection before request body parsing."""
    body = f'{{"code":"{code}","message":"{message}"}}'.encode()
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
