"""Expose account administration through Gateway-authenticated, non-cacheable HTTP.

The existing ingress middleware authenticates Gateway on public deployments.
This transport validates its identity headers; the application service authorizes
staff before any account lookup. Expected errors never echo query or account data.
Reactivation uses the same identity dependency and delegates transaction ownership
to its persistence adapter rather than committing partial work in the router.
"""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, Response
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.gateway_auth import get_authenticated_user_id
from app.db.session import get_session
from app.modules.identity.administration.repository import (
    SqlAlchemyAccountReactivationRepository,
    SqlAlchemyAccountSuspensionRepository,
    SqlAlchemyAdministrativeUserRepository,
    SqlAlchemyUserInvestigationRepository,
)
from app.modules.identity.administration.schemas import (
    AdminUserInvestigation,
    AdminUserListQuery,
    AdminUserListResponse,
)
from app.modules.identity.administration.service import (
    AccountSuspensionRepository,
    AdministrativeAccountNotFoundError,
    AdministrativeActor,
    InvalidUserListCursorError,
    StaffRequiredError,
    list_administrative_users,
    reactivate_account,
    read_user_investigation,
    suspend_account,
)

router = APIRouter(prefix="/api/v1/users", tags=["administration"])


def get_administrative_actor(
    request: Request,
    staff_header: Annotated[str | None, Header(alias="X-Discordia-Is-Staff")] = None,
) -> AdministrativeActor:
    """Accept one canonical staff boolean after the existing Gateway ingress check.

    Gateway strips client values and replaces them with current Users-confirmed
    identity. Missing, duplicate, or permissively truthy headers fail closed. Local
    runtimes without ingress credentials require network isolation, as profiles do.
    """
    user_id = get_authenticated_user_id(request)
    values = request.headers.getlist("X-Discordia-Is-Staff")
    if len(values) != 1 or staff_header not in {"true", "false"}:
        raise HTTPException(
            status_code=401,
            detail="Authentication required.",
            headers={"Cache-Control": "no-store"},
        )
    return AdministrativeActor(user_id=user_id, is_staff=staff_header == "true")


@router.get(
    "/admin",
    response_model=AdminUserListResponse,
    summary="List platform users for staff",
    description=(
        "Search by literal case-insensitive email or name prefix, optionally combined with "
        "active/suspended status. Order is descending creation time and UUID. Restart pagination "
        "after changing filters or when the cursor no longer exists or matches."
    ),
    responses={
        401: {"description": "Invalid identity"},
        403: {"description": "Platform staff required"},
        422: {"description": "Invalid query or cursor"},
    },
)
async def list_administrative_users_endpoint(
    query: Annotated[AdminUserListQuery, Query()],
    actor: Annotated[AdministrativeActor, Depends(get_administrative_actor)],
    session: Annotated[AsyncSession, Depends(get_session)],
    response: Response,
) -> AdminUserListResponse:
    """Delegate staff policy and return only the approved account summary projection."""
    result = await list_administrative_users(
        SqlAlchemyAdministrativeUserRepository(session), actor, query
    )
    response.headers["Cache-Control"] = "no-store"
    return result


@router.get(
    "/admin/{user_id}",
    response_model=AdminUserInvestigation,
    summary="Read the Users part of a staff investigation dossier",
    description=(
        "Staff only. Returns the account summary, validated activity days in the last 30 "
        "inclusive UTC days and the newest 20 platform account actions. Server memberships, "
        "reports and community moderation are read from Servers."
    ),
    responses={
        401: {"description": "Invalid identity"},
        403: {"description": "Platform staff required"},
        404: {"description": "Account not found"},
        422: {"description": "Invalid account identifier"},
    },
)
async def read_user_investigation_endpoint(
    user_id: UUID,
    actor: Annotated[AdministrativeActor, Depends(get_administrative_actor)],
    session: Annotated[AsyncSession, Depends(get_session)],
    response: Response,
) -> AdminUserInvestigation:
    """Delegate staff policy and the bounded read; dossier data is never cacheable."""
    result = await read_user_investigation(
        SqlAlchemyUserInvestigationRepository(session), actor, user_id
    )
    response.headers["Cache-Control"] = "no-store"
    return result


async def staff_required_handler(_request: Request, _error: StaffRequiredError) -> JSONResponse:
    """Keep administrative denial stable, value-free and non-cacheable."""
    return JSONResponse(
        status_code=403,
        content={"detail": "Platform staff required"},
        headers={"Cache-Control": "no-store"},
    )


@router.post(
    "/admin/{user_id}/reactivations",
    status_code=204,
    response_class=Response,
    summary="Reactivate a suspended platform account",
    description=(
        "Staff only. Restore access and require a new login; old sessions remain invalid. "
        "An already-active account is unchanged, including its current sessions and audit."
    ),
    responses={
        401: {"description": "Invalid identity"},
        403: {"description": "Platform staff required"},
        404: {"description": "Account not found"},
        422: {"description": "Invalid account identifier"},
    },
)
async def reactivate_account_endpoint(
    user_id: UUID,
    actor: Annotated[AdministrativeActor, Depends(get_administrative_actor)],
    session: Annotated[AsyncSession, Depends(get_session)],
) -> Response:
    """Delegate the atomic transition using the existing trusted staff identity."""
    await reactivate_account(SqlAlchemyAccountReactivationRepository(session), actor, user_id)
    return Response(status_code=204, headers={"Cache-Control": "no-store"})


def get_account_suspension_repository(request: Request):
    """Provide the isolated Users transaction required by a suspension command."""
    return SqlAlchemyAccountSuspensionRepository(request.app.state.session_factory)


@router.post(
    "/admin/{target_user_id}/suspensions",
    status_code=204,
    response_class=Response,
    summary="Suspend a platform account",
    description=(
        "Staff only. Invalidates prior sessions and is idempotent when the account is already "
        "suspended."
    ),
    responses={
        401: {"description": "Invalid identity"},
        403: {"description": "Platform staff required"},
        404: {"description": "Account not found"},
        422: {"description": "Invalid account identifier"},
    },
)
async def suspend_user_account(
    target_user_id: UUID,
    actor: Annotated[AdministrativeActor, Depends(get_administrative_actor)],
    repository: Annotated[AccountSuspensionRepository, Depends(get_account_suspension_repository)],
) -> Response:
    """Delegate the account-first atomic transition with the trusted staff identity."""
    await suspend_account(
        actor=actor,
        target_user_id=target_user_id,
        repository=repository,
    )
    return Response(status_code=204, headers={"Cache-Control": "no-store"})


async def administrative_account_not_found_handler(
    _request: Request, _error: AdministrativeAccountNotFoundError
) -> JSONResponse:
    """Keep an authorized missing-target result stable and free of private data."""
    return JSONResponse(
        status_code=404,
        content={"detail": "Account not found"},
        headers={"Cache-Control": "no-store"},
    )


async def invalid_user_list_cursor_handler(
    _request: Request, _error: InvalidUserListCursorError
) -> JSONResponse:
    """Require pagination restart without disclosing why the anchor disappeared."""
    return JSONResponse(
        status_code=422,
        content={"detail": "Invalid user list cursor"},
        headers={"Cache-Control": "no-store"},
    )
