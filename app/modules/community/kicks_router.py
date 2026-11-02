"""Expose exact-incarnation expulsion through the existing trusted Gateway actor.

Servers rechecks current permission and hierarchy under its mutation fence. HTTP
success acknowledges the transaction, not eventual downstream connection cleanup.
"""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Response

from app.modules.community.deps import get_current_user_id, get_kick_service
from app.modules.community.moderation import ModerationService

router = APIRouter()


@router.delete(
    "/{server_id}/members/{membership_id}",
    status_code=204,
    summary="Expel one membership without preventing invitation reentry",
    responses={
        403: {"description": "Missing required permission or target hierarchy"},
        404: {"description": "Server member unavailable"},
        422: {"description": "Invalid server or membership identifier"},
    },
)
async def kick_member_endpoint(
    server_id: UUID,
    membership_id: UUID,
    actor: Annotated[UUID, Depends(get_current_user_id)],
    moderation: Annotated[ModerationService, Depends(get_kick_service)],
) -> Response:
    """Confirm committed removal or an authorized unchanged old-incarnation retry.

    No user identity is accepted from the body, and the selected membership ID
    cannot follow a later rejoin. The service owns all policy and commit decisions.
    """
    await moderation.kick_member(server_id, actor, membership_id)
    return Response(status_code=204, headers={"Cache-Control": "no-store"})
