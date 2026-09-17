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
