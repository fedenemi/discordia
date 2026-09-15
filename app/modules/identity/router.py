"""Expose public and internal HTTP contracts for authenticated sessions.

Public routes establish, refresh, and revoke one login session. The internal route
accepts immutable access-token claims already verified by Gateway and returns only
current Users-owned identity. This module validates transport choices and browser
origins; password, lifecycle, and persistence decisions remain in application and
infrastructure layers.
"""

from dataclasses import dataclass
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response, status
from fastapi.responses import JSONResponse

from app.core.config import Settings
from app.core.errors import InvalidRequestError, InvalidRequestErrorResponse
from app.modules.identity.authentication import (
    EstablishedSession,
    InvalidCredentialsError,
    LoginCommand,
    LoginService,
)
from app.modules.identity.schemas import (
    AuthenticationErrorResponse,
    CreateSessionRequest,
    CreateSessionResponse,
    InvalidSessionErrorResponse,
    RefreshSessionRequest,
    RefreshTokenDelivery,
    SessionIdentity,
    SessionValidationRequest,
    SessionValidationResponse,
    UntrustedOriginErrorResponse,
)
from app.modules.identity.sessions import (
    InvalidSessionError,
    SessionLifecycleService,
    SessionValidationClaims,
)

router = APIRouter(prefix="/api/v1/users", tags=["sessions"])
internal_router = APIRouter(prefix="/internal/v1", tags=["internal-sessions"])


class DisallowedRefreshCookieOriginError(Exception):
    """Reject cookie-authenticated mutations from outside the configured web origins."""


@dataclass(frozen=True)
class PresentedRefreshCredential:
    """Carry one refresh credential with the transport channel that supplied it."""

    refresh_token: str | None
    was_delivered_by_cookie: bool


def get_login_service(request: Request) -> LoginService:
    """Expose the startup-wired service as an overridable FastAPI dependency."""
    return request.app.state.login_service


def get_session_lifecycle_service(request: Request) -> SessionLifecycleService:
    """Expose the startup-wired lifecycle service as an overridable dependency."""
    return request.app.state.session_lifecycle_service


@router.post(
    "/sessions",
    response_model=CreateSessionResponse,
    response_model_exclude_none=True,
    status_code=status.HTTP_201_CREATED,
    responses={
        status.HTTP_401_UNAUTHORIZED: {"model": AuthenticationErrorResponse},
        status.HTTP_422_UNPROCESSABLE_CONTENT: {"model": InvalidRequestErrorResponse},
    },
)
async def create_session(
    submitted_credentials: CreateSessionRequest,
    response: Response,
    request: Request,
    login_service: Annotated[LoginService, Depends(get_login_service)],
) -> CreateSessionResponse:
    """Map a committed login result to exactly one client-specific refresh channel."""

    established_session = await login_service.establish(
        LoginCommand(email=submitted_credentials.email, password=submitted_credentials.password),
    )
    return deliver_established_session(
        established_session,
        submitted_credentials.refresh_token_delivery,
        response,
        request.app.state.settings,
    )


@router.post(
    "/sessions/refresh",
    response_model=CreateSessionResponse,
    response_model_exclude_none=True,
    responses={
        status.HTTP_401_UNAUTHORIZED: {"model": InvalidSessionErrorResponse},
        status.HTTP_403_FORBIDDEN: {"model": UntrustedOriginErrorResponse},
        status.HTTP_422_UNPROCESSABLE_CONTENT: {"model": InvalidRequestErrorResponse},
    },
)
async def refresh_session(
    request: Request,
    response: Response,
    session_lifecycle: Annotated[SessionLifecycleService, Depends(get_session_lifecycle_service)],
    submitted_refresh: RefreshSessionRequest | None = None,
) -> CreateSessionResponse:
    """Rotate one cookie or native credential and preserve its delivery channel."""

    settings: Settings = request.app.state.settings
    presented_refresh = _resolve_refresh_credential(submitted_refresh, request, settings)
    if presented_refresh.refresh_token is None:
        raise InvalidSessionError

    refreshed_session = await session_lifecycle.refresh(presented_refresh.refresh_token)
    response.headers["Cache-Control"] = "no-store"
    response_body_refresh_token: str | None = refreshed_session.refresh_token
    if presented_refresh.was_delivered_by_cookie:
        _set_refresh_cookie(
            response,
            refreshed_session.refresh_token,
            settings,
            refreshed_session.session_expires_at,
        )
        response_body_refresh_token = None
    return CreateSessionResponse(
        access_token=refreshed_session.access_token,
        access_token_expires_at=refreshed_session.access_token_expires_at,
        session_expires_at=refreshed_session.session_expires_at,
        identity=SessionIdentity(
            user_id=refreshed_session.user_id,
            session_id=refreshed_session.session_id,
            is_staff=refreshed_session.is_staff,
        ),
        refresh_token=response_body_refresh_token,
    )


@router.delete(
    "/sessions/current",
    status_code=status.HTTP_204_NO_CONTENT,
    responses={
        status.HTTP_403_FORBIDDEN: {"model": UntrustedOriginErrorResponse},
        status.HTTP_422_UNPROCESSABLE_CONTENT: {"model": InvalidRequestErrorResponse},
    },
)
async def logout_session(
    request: Request,
    session_lifecycle: Annotated[SessionLifecycleService, Depends(get_session_lifecycle_service)],
    submitted_refresh: RefreshSessionRequest | None = None,
) -> Response:
    """Revoke the presented current session idempotently and clear its browser cookie."""

    settings: Settings = request.app.state.settings
    presented_refresh = _resolve_refresh_credential(submitted_refresh, request, settings)
    await session_lifecycle.logout(presented_refresh.refresh_token)
    response = Response(status_code=status.HTTP_204_NO_CONTENT)
    response.headers["Cache-Control"] = "no-store"
    if presented_refresh.was_delivered_by_cookie:
        response.delete_cookie(
            key=settings.auth.refresh_cookie_name,
            path="/api/v1/users/sessions",
            secure=settings.auth.refresh_cookie_secure,
            httponly=True,
            samesite="lax",
        )
    return response


@internal_router.post(
    "/session-validations",
    response_model=SessionValidationResponse,
    responses={status.HTTP_401_UNAUTHORIZED: {"model": InvalidSessionErrorResponse}},
)
async def validate_session(
    verified_claims: SessionValidationRequest,
    response: Response,
    session_lifecycle: Annotated[SessionLifecycleService, Depends(get_session_lifecycle_service)],
) -> SessionValidationResponse:
    """Resolve Gateway-verified immutable claims to authoritative current identity."""

    current_identity = await session_lifecycle.validate(
        SessionValidationClaims(
            user_id=verified_claims.user_id,
            session_id=verified_claims.session_id,
            security_version=verified_claims.security_version,
        )
    )
    response.headers["Cache-Control"] = "no-store"
    return SessionValidationResponse(
        user_id=current_identity.user_id,
        session_id=current_identity.session_id,
        security_version=current_identity.security_version,
        is_staff=current_identity.is_staff,
    )


def _resolve_refresh_credential(
    submitted_refresh: RefreshSessionRequest | None,
    request: Request,
    settings: Settings,
) -> PresentedRefreshCredential:
    """Require exclusive body/cookie input and authenticate a browser cookie's origin."""

    body_refresh_token = submitted_refresh.refresh_token if submitted_refresh is not None else None
    cookie_refresh_token = request.cookies.get(settings.auth.refresh_cookie_name)
    if body_refresh_token is not None and cookie_refresh_token is not None:
        raise InvalidRequestError
    if cookie_refresh_token is not None:
        _require_allowed_refresh_cookie_origin(request, settings)
        return PresentedRefreshCredential(
            refresh_token=cookie_refresh_token,
            was_delivered_by_cookie=True,
        )
    return PresentedRefreshCredential(
        refresh_token=body_refresh_token,
        was_delivered_by_cookie=False,
    )


def deliver_established_session(
    established_session: EstablishedSession,
    delivery: RefreshTokenDelivery,
    response: Response,
    settings: Settings,
) -> CreateSessionResponse:
    """Apply the same exclusive refresh-delivery contract to login and registration."""
    response.headers["Cache-Control"] = "no-store"
    refresh_token: str | None = None
    if delivery is RefreshTokenDelivery.COOKIE:
        _set_refresh_cookie(
            response,
            established_session.refresh_token,
            settings,
            established_session.session_expires_at,
        )
    else:
        refresh_token = established_session.refresh_token
    return CreateSessionResponse(
        access_token=established_session.access_token,
        access_token_expires_at=established_session.access_token_expires_at,
        session_expires_at=established_session.session_expires_at,
        identity=SessionIdentity(
            user_id=established_session.user_id,
            session_id=established_session.session_id,
            is_staff=established_session.is_staff,
        ),
        refresh_token=refresh_token,
    )


def _require_allowed_refresh_cookie_origin(request: Request, settings: Settings) -> None:
    """Fail closed unless the browser-supplied Origin exactly matches configuration."""
    request_origin = request.headers.get("origin")
    if (
        request_origin is None
        or request_origin not in settings.auth.refresh_cookie_allowed_origin_values
    ):
        raise DisallowedRefreshCookieOriginError


def _set_refresh_cookie(
    response: Response,
    refresh_token: str,
    settings: Settings,
    expires_at: datetime,
) -> None:
    """Apply one browser policy without sliding beyond the absolute session expiry."""
    response.set_cookie(
        key=settings.auth.refresh_cookie_name,
        value=refresh_token,
        expires=expires_at,
        path="/api/v1/users/sessions",
        secure=settings.auth.refresh_cookie_secure,
        httponly=True,
        samesite="lax",
    )


async def invalid_credentials_handler(
    _request: Request,
    _exception: InvalidCredentialsError,
) -> JSONResponse:
    """Prevent credential and account-state enumeration through HTTP differences."""
    error = AuthenticationErrorResponse()
    return JSONResponse(
        status_code=status.HTTP_401_UNAUTHORIZED,
        content=error.model_dump(),
        headers={"Cache-Control": "no-store"},
    )


async def invalid_session_handler(
    _request: Request,
    _exception: InvalidSessionError,
) -> JSONResponse:
    """Collapse malformed, unknown, expired, revoked, and stale session failures."""
    error = InvalidSessionErrorResponse()
    return JSONResponse(
        status_code=status.HTTP_401_UNAUTHORIZED,
        content=error.model_dump(),
        headers={"Cache-Control": "no-store"},
    )


async def disallowed_refresh_cookie_origin_handler(
    _request: Request,
    _exception: DisallowedRefreshCookieOriginError,
) -> JSONResponse:
    """Reject browser cross-origin mutation without revealing configured origins."""
    error = UntrustedOriginErrorResponse()
    return JSONResponse(
        status_code=status.HTTP_403_FORBIDDEN,
        content=error.model_dump(),
        headers={"Cache-Control": "no-store"},
    )
