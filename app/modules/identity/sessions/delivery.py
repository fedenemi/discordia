"""Apply the client-specific delivery policy for established session credentials."""

from datetime import datetime

from fastapi import Response

from app.core.config import Settings
from app.modules.identity.sessions.login import EstablishedSession
from app.modules.identity.sessions.schemas import (
    CreateSessionResponse,
    RefreshTokenDelivery,
    SessionIdentity,
)


def deliver_established_session(
    established_session: EstablishedSession,
    delivery: RefreshTokenDelivery,
    response: Response,
    settings: Settings,
) -> CreateSessionResponse:
    """Return one session through exactly the browser or native refresh channel."""
    response.headers["Cache-Control"] = "no-store"
    refresh_token: str | None = None
    if delivery is RefreshTokenDelivery.COOKIE:
        set_refresh_cookie(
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


def set_refresh_cookie(
    response: Response,
    refresh_token: str,
    settings: Settings,
    expires_at: datetime,
) -> None:
    """Keep refresh credentials scoped to the initiating site and session expiry.

    Secure deployments can serve Web and Gateway from different sites, so their
    cookie must be available to a credentialed cross-site refresh. Partitioning
    confines it to the top-level site that established the session. Local HTTP
    retains SameSite=Lax because cross-site cookies require Secure.
    """
    response.set_cookie(
        key=settings.auth.refresh_cookie_name,
        value=refresh_token,
        expires=expires_at,
        path="/api/v1/users/sessions",
        secure=settings.auth.refresh_cookie_secure,
        httponly=True,
        samesite="none" if settings.auth.refresh_cookie_secure else "lax",
    )
    _partition_secure_cookie(response, settings)


def delete_refresh_cookie(response: Response, settings: Settings) -> None:
    """Expire the cookie with the same site, path, and partition attributes used at issuance."""
    response.delete_cookie(
        key=settings.auth.refresh_cookie_name,
        path="/api/v1/users/sessions",
        secure=settings.auth.refresh_cookie_secure,
        httponly=True,
        samesite="none" if settings.auth.refresh_cookie_secure else "lax",
    )
    _partition_secure_cookie(response, settings)


def _partition_secure_cookie(response: Response, settings: Settings) -> None:
    """Add CHIPS to Starlette's serialized cookie on the pinned Python 3.13 runtime.

    Starlette rejects its `partitioned=True` argument on Python 3.13. It has
    already serialized the sole cookie header at this point, so appending this
    fixed attribute does not handle credential bytes or change their encoding.
    """
    if settings.auth.refresh_cookie_secure:
        response.headers["set-cookie"] += "; Partitioned"
