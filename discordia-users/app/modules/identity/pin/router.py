"""Expose enrollment and native session creation for device-bound PIN access."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Request, Response, status
from fastapi.responses import JSONResponse

from app.core.errors import InvalidRequestErrorResponse
from app.core.gateway_auth import get_authenticated_user_id
from app.modules.identity.pin.schemas import (
    CreatePinSessionRequest,
    EnrollPinRequest,
    EnrollPinResponse,
    InvalidPinCredentialsResponse,
    PinEnrollmentUnavailableResponse,
    PinTemporarilyLockedResponse,
)
from app.modules.identity.pin.service import (
    AuthenticateWithPinCommand,
    EnrollPinCommand,
    InvalidPinCredentialsError,
    PinAuthenticationService,
    PinEnrollmentService,
    PinEnrollmentUnavailableError,
    PinTemporarilyLockedError,
)
from app.modules.identity.sessions.delivery import deliver_established_session
from app.modules.identity.sessions.schemas import CreateSessionResponse, RefreshTokenDelivery

router = APIRouter(prefix="/api/v1/users", tags=["device-pin"])


def get_pin_enrollment_service(request: Request) -> PinEnrollmentService:
    """Expose the startup-wired enrollment service as an overridable dependency."""
    return request.app.state.pin_enrollment_service


def get_pin_authentication_service(request: Request) -> PinAuthenticationService:
    """Expose the startup-wired authentication service as an overridable dependency."""
    return request.app.state.pin_authentication_service


@router.post(
    "/me/pin-credentials",
    response_model=EnrollPinResponse,
    status_code=status.HTTP_201_CREATED,
    responses={
        status.HTTP_401_UNAUTHORIZED: {"model": PinEnrollmentUnavailableResponse},
        status.HTTP_422_UNPROCESSABLE_CONTENT: {"model": InvalidRequestErrorResponse},
    },
)
async def enroll_pin(
    submitted: EnrollPinRequest,
    response: Response,
    user_id: Annotated[UUID, Depends(get_authenticated_user_id)],
    service: Annotated[PinEnrollmentService, Depends(get_pin_enrollment_service)],
) -> EnrollPinResponse:
    """Enroll this installation without accepting a client-selected device identity."""
    enrolled = await service.enroll(EnrollPinCommand(user_id=user_id, pin=submitted.pin))
    response.headers["Cache-Control"] = "no-store"
    return EnrollPinResponse(
        device_credential=enrolled.device_credential,
        created_at=enrolled.created_at,
    )


@router.post(
    "/sessions/pin",
    response_model=CreateSessionResponse,
    response_model_exclude_none=True,
    status_code=status.HTTP_201_CREATED,
    responses={
        status.HTTP_401_UNAUTHORIZED: {"model": InvalidPinCredentialsResponse},
        status.HTTP_423_LOCKED: {"model": PinTemporarilyLockedResponse},
        status.HTTP_422_UNPROCESSABLE_CONTENT: {"model": InvalidRequestErrorResponse},
    },
)
async def create_pin_session(
    submitted: CreatePinSessionRequest,
    response: Response,
    request: Request,
    service: Annotated[PinAuthenticationService, Depends(get_pin_authentication_service)],
) -> CreateSessionResponse:
    """Return the existing native session contract after both PIN factors succeed."""
    established = await service.establish(
        AuthenticateWithPinCommand(
            device_credential=submitted.device_credential,
            pin=submitted.pin,
        )
    )
    return deliver_established_session(
        established,
        RefreshTokenDelivery.BODY,
        response,
        request.app.state.settings,
    )


async def invalid_pin_credentials_handler(
    _request: Request,
    _exception: InvalidPinCredentialsError,
) -> JSONResponse:
    """Hide whether possession, knowledge, or account state caused rejection."""
    return JSONResponse(
        status_code=status.HTTP_401_UNAUTHORIZED,
        content=InvalidPinCredentialsResponse().model_dump(),
        headers={"Cache-Control": "no-store"},
    )


async def pin_temporarily_locked_handler(
    _request: Request,
    exception: PinTemporarilyLockedError,
) -> JSONResponse:
    """Direct this installation to full authentication during its lock window."""
    return JSONResponse(
        status_code=status.HTTP_423_LOCKED,
        content=PinTemporarilyLockedResponse(retry_at=exception.retry_at).model_dump(mode="json"),
        headers={"Cache-Control": "no-store"},
    )


async def pin_enrollment_unavailable_handler(
    _request: Request,
    _exception: PinEnrollmentUnavailableError,
) -> JSONResponse:
    """Fail closed when account state changes after Gateway authentication."""
    return JSONResponse(
        status_code=status.HTTP_401_UNAUTHORIZED,
        content=PinEnrollmentUnavailableResponse().model_dump(),
        headers={"Cache-Control": "no-store"},
    )
