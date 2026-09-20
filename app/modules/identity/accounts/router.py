"""Expose the public account-registration HTTP contract.

This transport adapter bounds untrusted input, delegates account policy and atomic
persistence to ``RegistrationService``, and translates its expected failures into
stable value-free responses. Successful registration reuses the credential-delivery
policy owned by the sessions capability rather than duplicating cookie or token rules.
"""

from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from app.core.errors import InvalidRequestErrorResponse
from app.modules.identity.accounts.registration import (
    EmailAlreadyRegisteredError,
    InvalidDisplayNameError,
    InvalidRegistrationEmailError,
    RegistrationCommand,
    RegistrationService,
)
from app.modules.identity.accounts.schemas import (
    EmailInUseErrorResponse,
    InvalidDisplayNameErrorResponse,
    InvalidEmailErrorResponse,
    RegisterAccountRequest,
    WeakPasswordErrorResponse,
)
from app.modules.identity.passwords import WeakPasswordError
from app.modules.identity.sessions.delivery import deliver_established_session
from app.modules.identity.sessions.schemas import CreateSessionResponse

router = APIRouter(prefix="/api/v1/users", tags=["users"])


def get_registration_service(request: Request) -> RegistrationService:
    """Expose the startup-wired registration service as an overridable dependency."""
    return request.app.state.registration_service


@router.post(
    "",
    response_model=CreateSessionResponse,
    response_model_exclude_none=True,
    status_code=status.HTTP_201_CREATED,
    responses={
        status.HTTP_409_CONFLICT: {"model": EmailInUseErrorResponse},
        status.HTTP_422_UNPROCESSABLE_CONTENT: {
            "model": (
                InvalidRequestErrorResponse
                | InvalidEmailErrorResponse
                | WeakPasswordErrorResponse
                | InvalidDisplayNameErrorResponse
            )
        },
    },
)
async def register_account(
    submitted_registration: RegisterAccountRequest,
    response: Response,
    request: Request,
    registration_service: Annotated[RegistrationService, Depends(get_registration_service)],
) -> CreateSessionResponse:
    """Create account state and deliver its committed initial session through one channel."""
    established_session = await registration_service.register(
        RegistrationCommand(
            display_name=submitted_registration.display_name,
            email=submitted_registration.email,
            password=submitted_registration.password,
        )
    )
    return deliver_established_session(
        established_session,
        submitted_registration.refresh_token_delivery,
        response,
        request.app.state.settings,
    )


async def email_already_registered_handler(
    _request: Request,
    _exception: EmailAlreadyRegisteredError,
) -> JSONResponse:
    """Return the duplicate-email result required by the registration story."""
    return _registration_error_response(status.HTTP_409_CONFLICT, EmailInUseErrorResponse())


async def invalid_registration_email_handler(
    _request: Request,
    _exception: InvalidRegistrationEmailError,
) -> JSONResponse:
    """Hide validator internals behind the stable malformed-email contract."""
    return _registration_error_response(
        status.HTTP_422_UNPROCESSABLE_CONTENT,
        InvalidEmailErrorResponse(),
    )


async def weak_password_handler(
    _request: Request,
    _exception: WeakPasswordError,
) -> JSONResponse:
    """Return the fixed password requirements without reflecting submitted material."""
    return _registration_error_response(
        status.HTTP_422_UNPROCESSABLE_CONTENT,
        WeakPasswordErrorResponse(),
    )


async def invalid_display_name_handler(
    _request: Request,
    _exception: InvalidDisplayNameError,
) -> JSONResponse:
    """Translate a whitespace-only name into one stable client error."""
    return _registration_error_response(
        status.HTTP_422_UNPROCESSABLE_CONTENT,
        InvalidDisplayNameErrorResponse(),
    )


def _registration_error_response(status_code: int, error: BaseModel) -> JSONResponse:
    """Keep every expected registration failure non-cacheable and value-free."""
    return JSONResponse(
        status_code=status_code,
        content=error.model_dump(),
        headers={"Cache-Control": "no-store"},
    )
