"""Expose Google proof exchange without changing password or session contracts.

Browser origins must exactly match the existing session allowlist, including
login itself so an attacker cannot swap another browser into an attacker-owned
session. Native requests use explicit body credentials and no ambient cookies.
The application service, not this transport, owns linking and account creation.
"""

import logging
from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from app.modules.identity.federation.service import (
    FederatedLinkRequiredError,
    FederatedRegistrationRequiredError,
    FederationConflictError,
    FederationUnavailableError,
    GoogleChallengeService,
    GoogleLoginService,
    InvalidFederatedProofError,
)
from app.modules.identity.sessions.delivery import deliver_established_session
from app.modules.identity.sessions.router import DisallowedRefreshCookieOriginError
from app.modules.identity.sessions.schemas import CreateSessionResponse, RefreshTokenDelivery

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v1/users/sessions/federated/google", tags=["google-login"])


class GoogleChallengeResponse(BaseModel):
    challenge: str
    nonce: str


class GoogleLoginRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    challenge: str = Field(repr=False, pattern=r"^[A-Za-z0-9_-]{43}$")
    id_token: str = Field(min_length=1, max_length=8192, repr=False)
    link_password: str | None = Field(default=None, min_length=1, max_length=1024, repr=False)
    refresh_token_delivery: RefreshTokenDelivery


class FederatedUserResponse(BaseModel):
    email: str
    display_name: str


class GoogleLoginResponse(CreateSessionResponse):
    user: FederatedUserResponse


def get_google_login(request: Request) -> GoogleLoginService:
    """Expose the composed application service without constructing I/O per request."""
    return request.app.state.google_login_service


def _require_origin(request: Request, *, cookie: bool = False) -> None:
    """Reject foreign browser origins and require an origin for cookie delivery."""
    origin = request.headers.get("origin")
    allowed = request.app.state.settings.auth.refresh_cookie_allowed_origin_values
    if (cookie or origin is not None) and origin not in allowed:
        raise DisallowedRefreshCookieOriginError


@router.post("/challenges", status_code=201, response_model=GoogleChallengeResponse)
async def create_challenge(request: Request, response: Response) -> GoogleChallengeResponse:
    """Issue no session; return a five-minute attempt only when Google is configured."""
    _require_origin(request)
    if not request.app.state.settings.google.client_id:
        raise FederationUnavailableError
    service: GoogleChallengeService = request.app.state.google_challenge_service
    challenge = await service.create()
    response.headers["Cache-Control"] = "no-store"
    return GoogleChallengeResponse(challenge=challenge.challenge, nonce=challenge.nonce)


@router.post(
    "", status_code=201, response_model=GoogleLoginResponse, response_model_exclude_none=True
)
async def google_login(
    submitted: GoogleLoginRequest,
    request: Request,
    response: Response,
    service: Annotated[GoogleLoginService, Depends(get_google_login)],
) -> GoogleLoginResponse:
    """Deliver a committed Discordia session via exactly the existing cookie/body channel."""
    _require_origin(request, cookie=submitted.refresh_token_delivery is RefreshTokenDelivery.COOKIE)
    result = await service.establish(
        challenge=submitted.challenge,
        proof=submitted.id_token,
        link_password=submitted.link_password,
    )
    delivered = deliver_established_session(
        result.session, submitted.refresh_token_delivery, response, request.app.state.settings
    )
    return GoogleLoginResponse(
        **delivered.model_dump(),
        user=FederatedUserResponse(email=result.email, display_name=result.display_name),
    )


async def federation_error_handler(
    _request: Request,
    error: InvalidFederatedProofError
    | FederationUnavailableError
    | FederatedRegistrationRequiredError
    | FederatedLinkRequiredError
    | FederationConflictError,
) -> JSONResponse:
    """Return stable failures without provider diagnostics, tokens, or submitted passwords.

    The log line carries only the public failure code. No account identifier is
    available here, and the Google subject and email are deliberately not logged.
    """
    if isinstance(error, FederationUnavailableError):
        status, code, message = (
            503,
            "federation_unavailable",
            "Google login is unavailable. Use password login or recovery.",
        )
    elif isinstance(error, FederatedRegistrationRequiredError):
        status, code, message = (
            409,
            "federated_registration_required",
            "Register with email and password first, then link Google.",
        )
    elif isinstance(error, FederatedLinkRequiredError):
        status, code, message = (
            409,
            "federated_link_required",
            "Confirm your Discordia password to link this account.",
        )
    elif isinstance(error, FederationConflictError):
        status, code, message = (
            409,
            "federation_conflict",
            "Account changed. Start a new login attempt.",
        )
    else:
        status, code, message = (
            401,
            "invalid_federated_proof",
            "Google login could not be verified.",
        )
    logger.info("Google login rejected", extra={"reason": code})
    return JSONResponse(
        status_code=status,
        content={"code": code, "message": message},
        headers={"Cache-Control": "no-store"},
    )
