"""Expose the public enumeration-resistant password-recovery request contract.

The adapter validates bounded input, delegates all eligibility and transaction rules
to the application service, and returns one non-cacheable response for every valid
request. Disabled deployments fail closed without requiring recovery key material.
"""

from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response, status
from fastapi.responses import JSONResponse

from app.core.errors import InvalidRequestErrorResponse
from app.modules.identity.recovery.schemas import (
    InvalidRecoveryEmailErrorResponse,
    PasswordRecoveryAcceptedResponse,
    PasswordRecoveryRequest,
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
