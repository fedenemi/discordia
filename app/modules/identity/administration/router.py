"""Expose the Gateway-authenticated staff account-suspension HTTP contract.

Gateway strips public identity headers after session validation. This router accepts
only that canonical context, then delegates staff authorization and all account state
changes to the Users-owned administration service.
"""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.responses import JSONResponse

from app.core.gateway_auth import get_authenticated_user_id
from app.modules.identity.administration.repository import SqlAlchemyAccountSuspensionRepository
from app.modules.identity.administration.service import (
    AccountSuspensionRepository,
    AdministrativeAccountNotFoundError,
    AdministrativeActor,
    StaffRequiredError,
    suspend_account,
)

router = APIRouter(prefix="/api/v1/users", tags=["administration"])


def get_administrative_actor(
    request: Request,
    user_id: Annotated[UUID, Depends(get_authenticated_user_id)],
) -> AdministrativeActor:
    """Build staff context only from exactly one canonical Gateway-injected header.

    Gateway owns stripping and injection, but this capability still treats malformed,
    duplicated, or noncanonical input as unauthenticated. A valid `false` value is an
    authenticated non-staff actor; the service must reject it before target discovery.
    """
    values = request.headers.getlist("X-Discordia-Is-Staff")
    if len(values) != 1 or values[0] not in {"true", "false"}:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required.",
            headers={"Cache-Control": "no-store"},
        )
    return AdministrativeActor(user_id=user_id, is_staff=values[0] == "true")


def get_account_suspension_repository(request: Request) -> AccountSuspensionRepository:
    """Provide the request's Users-owned PostgreSQL transaction boundary."""
    return SqlAlchemyAccountSuspensionRepository(request.app.state.session_factory)


@router.post(
    "/admin/{target_user_id}/suspensions",
    status_code=status.HTTP_204_NO_CONTENT,
    responses={
        status.HTTP_403_FORBIDDEN: {"description": "Staff access is required."},
        status.HTTP_404_NOT_FOUND: {"description": "Account not found."},
    },
)
async def suspend_user_account(
    target_user_id: UUID,
    actor: Annotated[AdministrativeActor, Depends(get_administrative_actor)],
    repository: Annotated[AccountSuspensionRepository, Depends(get_account_suspension_repository)],
) -> Response:
    """Suspend a target account or return the idempotent success result.

    The route contains no authorization or transaction policy: Users service code
    rejects non-staff actors before lookup and atomically commits suspension effects.
    The `204` response is non-cacheable whether this request caused the transition or
    observed its existing suspended state.
    """
    await suspend_account(
        actor=actor,
        target_user_id=target_user_id,
        repository=repository,
    )
    return Response(
        status_code=status.HTTP_204_NO_CONTENT,
        headers={"Cache-Control": "no-store"},
    )


async def staff_required_handler(
    _request: Request,
    _exception: StaffRequiredError,
) -> JSONResponse:
    """Return a stable, non-cacheable denial without revealing target account state."""
    return JSONResponse(
        status_code=status.HTTP_403_FORBIDDEN,
        content={"code": "staff_required", "message": "Staff access is required."},
        headers={"Cache-Control": "no-store"},
    )


async def administrative_account_not_found_handler(
    _request: Request,
    _exception: AdministrativeAccountNotFoundError,
) -> JSONResponse:
    """Return a target absence only after Users has authorized the staff actor."""
    return JSONResponse(
        status_code=status.HTTP_404_NOT_FOUND,
        content={"code": "account_not_found", "message": "Account not found."},
        headers={"Cache-Control": "no-store"},
    )
