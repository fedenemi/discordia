"""Expose authenticated 2FA management and public challenge completion contracts."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Request, Response, status
from fastapi.responses import JSONResponse

from app.core.errors import InvalidRequestErrorResponse
from app.core.gateway_auth import get_authenticated_user_id
from app.modules.identity.sessions.delivery import deliver_established_session
from app.modules.identity.sessions.schemas import CreateSessionResponse, RefreshTokenDelivery
from app.modules.identity.two_factor.schemas import (
    ConfirmTotpEnrollmentRequest,
    ConfirmTotpEnrollmentResponse,
    DisableTwoFactorRequest,
    InvalidCurrentPasswordResponse,
    InvalidTwoFactorChallengeResponse,
    InvalidTwoFactorCodeResponse,
    StartTotpEnrollmentResponse,
    TwoFactorAlreadyEnabledResponse,
    TwoFactorAttemptsExceededResponse,
    TwoFactorNotEnabledResponse,
    TwoFactorSetupUnavailableResponse,
    TwoFactorStateResponse,
    TwoFactorUnavailableResponse,
    VerifyTwoFactorSessionRequest,
)
from app.modules.identity.two_factor.service import (
    InvalidCurrentPasswordError,
    InvalidTwoFactorChallengeError,
    InvalidTwoFactorCodeError,
    TwoFactorAlreadyEnabledError,
    TwoFactorAttemptsExceededError,
    TwoFactorManagementService,
    TwoFactorNotEnabledError,
    TwoFactorSetupUnavailableError,
    TwoFactorUnavailableError,
    TwoFactorVerificationService,
    VerifyTwoFactorCommand,
)

router = APIRouter(prefix="/api/v1/users", tags=["two-factor"])


def get_two_factor_management_service(request: Request) -> TwoFactorManagementService:
    """Return the configured service or fail closed without exposing setup details."""
    service = request.app.state.two_factor_management_service
    if service is None:
        raise TwoFactorUnavailableError
    return service


def get_two_factor_verification_service(request: Request) -> TwoFactorVerificationService:
    """Return the configured verifier or fail closed before handling credentials."""
    service = request.app.state.two_factor_verification_service
    if service is None:
        raise TwoFactorUnavailableError
    return service


@router.get(
    "/me/two-factor",
    response_model=TwoFactorStateResponse,
    responses={status.HTTP_503_SERVICE_UNAVAILABLE: {"model": TwoFactorUnavailableResponse}},
)
async def get_two_factor_state(
    response: Response,
    user_id: Annotated[UUID, Depends(get_authenticated_user_id)],
    service: Annotated[
        TwoFactorManagementService,
        Depends(get_two_factor_management_service),
    ],
) -> TwoFactorStateResponse:
    state = await service.state(user_id)
    response.headers["Cache-Control"] = "no-store"
    return TwoFactorStateResponse(enabled=state.enabled, confirmed_at=state.confirmed_at)


@router.post(
    "/me/two-factor/totp",
    response_model=StartTotpEnrollmentResponse,
    status_code=status.HTTP_201_CREATED,
    responses={
        status.HTTP_409_CONFLICT: {"model": TwoFactorAlreadyEnabledResponse},
        status.HTTP_422_UNPROCESSABLE_CONTENT: {"model": InvalidRequestErrorResponse},
        status.HTTP_503_SERVICE_UNAVAILABLE: {"model": TwoFactorUnavailableResponse},
    },
)
async def start_totp_enrollment(
    response: Response,
    user_id: Annotated[UUID, Depends(get_authenticated_user_id)],
    service: Annotated[
        TwoFactorManagementService,
        Depends(get_two_factor_management_service),
    ],
) -> StartTotpEnrollmentResponse:
    started = await service.start(user_id)
    response.headers["Cache-Control"] = "no-store"
    return StartTotpEnrollmentResponse(
        provisioning_uri=started.provisioning_uri,
        expires_at=started.expires_at,
    )


@router.post(
    "/me/two-factor/totp/confirmation",
    response_model=ConfirmTotpEnrollmentResponse,
    responses={
        status.HTTP_401_UNAUTHORIZED: {"model": InvalidTwoFactorCodeResponse},
        status.HTTP_409_CONFLICT: {"model": TwoFactorSetupUnavailableResponse},
        status.HTTP_422_UNPROCESSABLE_CONTENT: {"model": InvalidRequestErrorResponse},
        status.HTTP_503_SERVICE_UNAVAILABLE: {"model": TwoFactorUnavailableResponse},
    },
)
async def confirm_totp_enrollment(
    submitted: ConfirmTotpEnrollmentRequest,
    response: Response,
    user_id: Annotated[UUID, Depends(get_authenticated_user_id)],
    service: Annotated[
        TwoFactorManagementService,
        Depends(get_two_factor_management_service),
    ],
) -> ConfirmTotpEnrollmentResponse:
    confirmed = await service.confirm(user_id, submitted.code)
    response.headers["Cache-Control"] = "no-store"
    return ConfirmTotpEnrollmentResponse(
        recovery_codes=list(confirmed.recovery_codes),
        confirmed_at=confirmed.confirmed_at,
    )


@router.delete(
    "/me/two-factor",
    status_code=status.HTTP_204_NO_CONTENT,
    responses={
        status.HTTP_401_UNAUTHORIZED: {"model": InvalidCurrentPasswordResponse},
        status.HTTP_409_CONFLICT: {"model": TwoFactorNotEnabledResponse},
        status.HTTP_422_UNPROCESSABLE_CONTENT: {"model": InvalidRequestErrorResponse},
        status.HTTP_503_SERVICE_UNAVAILABLE: {"model": TwoFactorUnavailableResponse},
    },
)
async def disable_two_factor(
    submitted: DisableTwoFactorRequest,
    user_id: Annotated[UUID, Depends(get_authenticated_user_id)],
    service: Annotated[
        TwoFactorManagementService,
        Depends(get_two_factor_management_service),
    ],
) -> Response:
    await service.disable(user_id, submitted.password)
    return Response(status_code=status.HTTP_204_NO_CONTENT, headers={"Cache-Control": "no-store"})


@router.post(
    "/sessions/two-factor",
    response_model=CreateSessionResponse,
    response_model_exclude_none=True,
    status_code=status.HTTP_201_CREATED,
    responses={
        status.HTTP_401_UNAUTHORIZED: {
            "model": InvalidTwoFactorChallengeResponse | InvalidTwoFactorCodeResponse
        },
        status.HTTP_429_TOO_MANY_REQUESTS: {"model": TwoFactorAttemptsExceededResponse},
        status.HTTP_422_UNPROCESSABLE_CONTENT: {"model": InvalidRequestErrorResponse},
        status.HTTP_503_SERVICE_UNAVAILABLE: {"model": TwoFactorUnavailableResponse},
    },
)
async def create_two_factor_session(
    submitted: VerifyTwoFactorSessionRequest,
    response: Response,
    request: Request,
    service: Annotated[
        TwoFactorVerificationService,
        Depends(get_two_factor_verification_service),
    ],
) -> CreateSessionResponse:
    established = await service.establish(
        VerifyTwoFactorCommand(
            challenge=submitted.challenge,
            totp_code=submitted.totp_code,
            recovery_code=submitted.recovery_code,
        )
    )
    return deliver_established_session(
        established.session,
        RefreshTokenDelivery(established.refresh_token_delivery),
        response,
        request.app.state.settings,
    )


def _error_response(status_code: int, body) -> JSONResponse:
    return JSONResponse(
        status_code=status_code,
        content=body.model_dump(),
        headers={"Cache-Control": "no-store"},
    )


async def two_factor_already_enabled_handler(
    _request: Request, _exception: TwoFactorAlreadyEnabledError
) -> JSONResponse:
    return _error_response(status.HTTP_409_CONFLICT, TwoFactorAlreadyEnabledResponse())


async def two_factor_setup_unavailable_handler(
    _request: Request, _exception: TwoFactorSetupUnavailableError
) -> JSONResponse:
    return _error_response(status.HTTP_409_CONFLICT, TwoFactorSetupUnavailableResponse())


async def invalid_two_factor_code_handler(
    _request: Request, _exception: InvalidTwoFactorCodeError
) -> JSONResponse:
    return _error_response(status.HTTP_401_UNAUTHORIZED, InvalidTwoFactorCodeResponse())


async def invalid_two_factor_challenge_handler(
    _request: Request, _exception: InvalidTwoFactorChallengeError
) -> JSONResponse:
    return _error_response(status.HTTP_401_UNAUTHORIZED, InvalidTwoFactorChallengeResponse())


async def two_factor_attempts_exceeded_handler(
    _request: Request, _exception: TwoFactorAttemptsExceededError
) -> JSONResponse:
    return _error_response(status.HTTP_429_TOO_MANY_REQUESTS, TwoFactorAttemptsExceededResponse())


async def invalid_current_password_handler(
    _request: Request, _exception: InvalidCurrentPasswordError
) -> JSONResponse:
    return _error_response(status.HTTP_401_UNAUTHORIZED, InvalidCurrentPasswordResponse())


async def two_factor_not_enabled_handler(
    _request: Request, _exception: TwoFactorNotEnabledError
) -> JSONResponse:
    return _error_response(status.HTTP_409_CONFLICT, TwoFactorNotEnabledResponse())


async def two_factor_unavailable_handler(
    _request: Request, _exception: TwoFactorUnavailableError
) -> JSONResponse:
    return _error_response(status.HTTP_503_SERVICE_UNAVAILABLE, TwoFactorUnavailableResponse())
