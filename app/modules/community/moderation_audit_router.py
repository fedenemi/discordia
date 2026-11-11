"""Expose the moderation audit catalog through Gateway-authenticated identity."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response

from app.modules.community.deps import (
    get_current_user_id,
    get_moderation_audit_service,
)
from app.modules.community.moderation_audit import ModerationAuditService
from app.modules.community.moderation_audit_schemas import (
    ModerationAuditEntryResponse,
    ModerationAuditPageResponse,
    ModerationAuditQuery,
)

router = APIRouter()
Actor = Annotated[UUID, Depends(get_current_user_id)]
Audit = Annotated[ModerationAuditService, Depends(get_moderation_audit_service)]


@router.get(
    "/{server_id}/moderation/audit",
    response_model=ModerationAuditPageResponse,
    summary="List the current server moderation audit log",
    responses={
        403: {"description": "Missing required permission"},
        404: {"description": "Moderation audit unavailable"},
        422: {"description": "Invalid query or moderation audit cursor"},
    },
)
async def list_moderation_audit_endpoint(
    server_id: UUID,
    query: Annotated[ModerationAuditQuery, Query()],
    actor: Actor,
    audit: Audit,
    response: Response,
) -> ModerationAuditPageResponse:
    """Reauthorize the actor and return one non-cacheable newest-first page."""
    entries, next_cursor = await audit.list_entries(
        server_id,
        actor,
        limit=query.limit,
        cursor=query.cursor,
    )
    response.headers["Cache-Control"] = "no-store"
    return ModerationAuditPageResponse(
        server_id=server_id,
        entries=[ModerationAuditEntryResponse.model_validate(entry) for entry in entries],
        next_cursor=next_cursor,
    )
