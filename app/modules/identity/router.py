"""Translate the public login contract while delegating all security decisions."""

from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response, status
from fastapi.responses import JSONResponse

from app.core.config import Settings
from app.core.errors import InvalidRequestErrorResponse
from app.modules.identity.authentication import (
    InvalidCredentialsError,
    LoginCommand,
    LoginService,
)
from app.modules.identity.schemas import (
    AuthenticationErrorResponse,
    CreateSessionRequest,
    CreateSessionResponse,
    RefreshTokenDelivery,
    SessionIdentity,
)

router = APIRouter(prefix="/api/v1/users", tags=["sessions"])


def get_login_service(request: Request) -> LoginService:
    """Expose the startup-wired service as an overridable FastAPI dependency."""
    return request.app.state.login_service


# for log in... we create an auth session.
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
    request_body: CreateSessionRequest,
    response: Response,
    request: Request,
    service: Annotated[LoginService, Depends(get_login_service)],
) -> CreateSessionResponse:
    """Map a committed login result to exactly one client-specific refresh channel."""

    established = await service.establish(
        LoginCommand(email=request_body.email, password=request_body.password),
    )
    settings: Settings = request.app.state.settings
    response.headers["Cache-Control"] = "no-store"

    refresh_token: str | None = None
    if request_body.refresh_token_delivery is RefreshTokenDelivery.COOKIE:
        response.set_cookie(
            key=settings.auth.refresh_cookie_name,
            value=established.refresh_token,
            max_age=settings.auth.session_ttl_seconds,
            path="/api/v1/users/sessions",
            secure=settings.auth.refresh_cookie_secure,
            httponly=True,
            samesite="lax",
        )
    else:
        refresh_token = established.refresh_token

    return CreateSessionResponse(
        access_token=established.access_token,
        access_token_expires_at=established.access_token_expires_at,
        session_expires_at=established.session_expires_at,
        identity=SessionIdentity(
            user_id=established.user_id,
            session_id=established.session_id,
            is_staff=established.is_staff,
        ),
        refresh_token=refresh_token,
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
