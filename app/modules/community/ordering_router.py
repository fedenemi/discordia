"""Expose the bounded, Gateway-authenticated navigation reorder command."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import get_session
from app.modules.community.deps import get_current_user_id
from app.modules.community.ordering import reorder_navigation
from app.modules.community.schemas import ReorderNavigationRequest, ReorderNavigationResponse

router = APIRouter()

CurrentUserId = Annotated[UUID, Depends(get_current_user_id)]
DbSession = Annotated[AsyncSession, Depends(get_session)]


@router.patch(
    "/{server_id}/navigation-order",
    response_model=ReorderNavigationResponse,
    summary="Move one category or channel in server navigation",
    description=(
        "Require current channel-management authority and the last observed order_version. "
        "Move a category within the server, or a channel within or across category groups; "
        "an explicit null category_id addresses General."
    ),
    responses={
        403: {"description": "Missing required permission"},
        404: {"description": "Server, category, or channel not found"},
        409: {"description": "Stale order version or duplicate destination name"},
        422: {"description": "Invalid payload or target position"},
    },
)
async def reorder_navigation_endpoint(
    server_id: UUID,
    body: ReorderNavigationRequest,
    user_id: CurrentUserId,
    session: DbSession,
    response: Response,
) -> ReorderNavigationResponse:
    """Return only a committed move acknowledgement and prevent shared caching."""
    result = await reorder_navigation(session, user_id, server_id, body)
    response.headers["Cache-Control"] = "no-store"
    return result
