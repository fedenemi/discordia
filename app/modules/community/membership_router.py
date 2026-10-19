"""Expose current self-membership and incarnation-specific voluntary departure.

Identity comes only from Gateway. The service rechecks ownership and membership;
an ID from an earlier read is a retry target, never permission to remove another
person. Responses describe local committed state, not downstream socket closure.
"""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import get_session
from app.modules.community.deps import get_current_user_id
from app.modules.community.membership_repository import SqlAlchemyMembershipRepository
from app.modules.community.memberships import (
    MembershipNotFoundError,
    MembershipService,
    OwnerCannotLeaveError,
)

router = APIRouter()
Actor = Annotated[UUID, Depends(get_current_user_id)]


class CurrentMembershipResponse(BaseModel):
    server_id: UUID
    membership_id: UUID
    is_owner: bool


def get_membership_service(
    session: Annotated[AsyncSession, Depends(get_session)],
) -> MembershipService:
    """Bind departure policy to the existing request-owned database session."""
    return MembershipService(SqlAlchemyMembershipRepository(session))


Memberships = Annotated[MembershipService, Depends(get_membership_service)]


@router.get(
    "/{server_id}/membership",
    response_model=CurrentMembershipResponse,
    summary="Read the authenticated user's current membership",
    responses={404: {"description": "Membership not found"}},
)
async def get_current_membership(
    server_id: UUID, actor: Actor, memberships: Memberships, response: Response
) -> CurrentMembershipResponse:
    """Return a minimal self snapshot, including while the server is suspended."""
    try:
        result = await memberships.current(server_id, actor)
    except MembershipNotFoundError as exc:
        raise HTTPException(status_code=404, detail="Membership not found") from exc
    response.headers["Cache-Control"] = "no-store"
    return CurrentMembershipResponse(
        server_id=result.server_id,
        membership_id=result.membership_id,
        is_owner=result.is_owner,
    )


@router.delete(
    "/{server_id}/membership/{membership_id}",
    status_code=204,
    summary="Leave only the authenticated user's specified membership incarnation",
    responses={409: {"description": "Owner must resolve ownership before leaving"}},
)
async def leave_server(
    server_id: UUID, membership_id: UUID, actor: Actor, memberships: Memberships
) -> Response:
    """Acknowledge commit or a safe no-op; never silently remove a later rejoin."""
    try:
        await memberships.leave(server_id, actor, membership_id)
    except OwnerCannotLeaveError as exc:
        raise HTTPException(
            status_code=409,
            detail="Transfer ownership or delete the server before leaving",
        ) from exc
    return Response(status_code=204, headers={"Cache-Control": "no-store"})
