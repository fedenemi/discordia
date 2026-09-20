"""Expose public password-recovery request and reset contracts.

The adapters validate bounded input and delegate transaction rules to application
services. Request acceptance stays enumeration-resistant, while reset consumption
returns stable value-free credential and password errors without creating a session.
"""

from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response, status
from fastapi.responses import JSONResponse

from app.core.errors import InvalidRequestErrorResponse
from app.modules.identity.accounts.schemas import WeakPasswordErrorResponse
from app.modules.identity.recovery.reset import (
    InvalidRecoveryLinkError,
    PasswordConfirmationMismatchError,
    PasswordResetCommand,
    PasswordResetService,
)
from app.modules.identity.recovery.schemas import (
    InvalidRecoveryEmailErrorResponse,
    InvalidRecoveryLinkErrorResponse,
    PasswordConfirmationMismatchErrorResponse,
    PasswordRecoveryAcceptedResponse,
    PasswordRecoveryRequest,
    PasswordResetRequest,
    RecoveryUnavailableErrorResponse,
)
from app.modules.identity.recovery.service import (
    InvalidRecoveryEmailError,
    RecoveryRequestCommand,
    RecoveryRequestService,
)

router = APIRouter(prefix="/api/v1/users", tags=["users"])


class RecoveryUnavailableError(Exception):
    """Signal that deployment configuration has not enabled protected recovery work."""


def get_recovery_service(request: Request) -> RecoveryRequestService:
    """Return the startup-wired service or fail closed before inspecting account input."""
    recovery_service: RecoveryRequestService | None = request.app.state.recovery_service
    if recovery_service is None:
        raise RecoveryUnavailableError
    return recovery_service


def get_password_reset_service(request: Request) -> PasswordResetService:
    """Return the always-wired reset service independently of issuance configuration."""
    return request.app.state.password_reset_service


@router.post(
    "/password-recovery-requests",
    response_model=PasswordRecoveryAcceptedResponse,
    status_code=status.HTTP_202_ACCEPTED,
    responses={
        status.HTTP_422_UNPROCESSABLE_CONTENT: {
            "model": InvalidRequestErrorResponse | InvalidRecoveryEmailErrorResponse
        },
        status.HTTP_503_SERVICE_UNAVAILABLE: {"model": RecoveryUnavailableErrorResponse},
    },
)
async def request_password_recovery(
    submitted_request: PasswordRecoveryRequest,
    response: Response,
    recovery_service: Annotated[RecoveryRequestService, Depends(get_recovery_service)],
) -> PasswordRecoveryAcceptedResponse:
    """Accept one valid request without disclosing account or throttle state."""
    await recovery_service.request(RecoveryRequestCommand(email=submitted_request.email))
    response.headers["Cache-Control"] = "no-store"
    return PasswordRecoveryAcceptedResponse()


@router.post(
    "/password-resets",
    status_code=status.HTTP_204_NO_CONTENT,
    responses={
        status.HTTP_400_BAD_REQUEST: {"model": InvalidRecoveryLinkErrorResponse},
        status.HTTP_422_UNPROCESSABLE_CONTENT: {
            "model": (
                InvalidRequestErrorResponse
                | WeakPasswordErrorResponse
                | PasswordConfirmationMismatchErrorResponse
            )
        },
    },
)
async def reset_password(
    submitted_reset: PasswordResetRequest,
    password_reset_service: Annotated[PasswordResetService, Depends(get_password_reset_service)],
) -> Response:
    """Replace the password without creating a new authenticated session."""
    await password_reset_service.reset(
        PasswordResetCommand(
            reset_id=submitted_reset.reset_id,
            token=submitted_reset.token,
            new_password=submitted_reset.new_password,
            new_password_confirmation=submitted_reset.new_password_confirmation,
        )
    )
    return Response(
        status_code=status.HTTP_204_NO_CONTENT,
        headers={"Cache-Control": "no-store"},
    )


async def invalid_recovery_email_handler(
    _request: Request,
    _exception: InvalidRecoveryEmailError,
) -> JSONResponse:
    """Hide validator details behind the existing stable malformed-email response."""
    return JSONResponse(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        content=InvalidRecoveryEmailErrorResponse().model_dump(),
        headers={"Cache-Control": "no-store"},
    )


async def recovery_unavailable_handler(
    _request: Request,
    _exception: RecoveryUnavailableError,
) -> JSONResponse:
    """Expose only a stable availability result when recovery is not configured."""
    return JSONResponse(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        content=RecoveryUnavailableErrorResponse().model_dump(),
        headers={"Cache-Control": "no-store", "Retry-After": "60"},
    )


async def invalid_recovery_link_handler(
    _request: Request,
    _exception: InvalidRecoveryLinkError,
) -> JSONResponse:
    """Make every malformed or unusable recovery credential externally identical."""
    return JSONResponse(
        status_code=status.HTTP_400_BAD_REQUEST,
        content=InvalidRecoveryLinkErrorResponse().model_dump(),
        headers={"Cache-Control": "no-store"},
    )


async def password_confirmation_mismatch_handler(
    _request: Request,
    _exception: PasswordConfirmationMismatchError,
) -> JSONResponse:
    """Return an actionable mismatch without reflecting either password value."""
    return JSONResponse(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        content=PasswordConfirmationMismatchErrorResponse().model_dump(),
        headers={"Cache-Control": "no-store"},
    )
