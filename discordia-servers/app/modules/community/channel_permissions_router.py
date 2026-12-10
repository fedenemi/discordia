"""Expose Gateway-authenticated, non-cacheable channel-role rule operations."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import get_session
from app.modules.community.channel_permission_schemas import (
    ChannelRoleOverrideResponse,
    ClearChannelRoleOverrideRequest,
    ReplaceChannelRoleOverrideRequest,
)
from app.modules.community.channel_permissions import (
    read_channel_role_override,
    replace_channel_role_override,
)
from app.modules.community.deps import get_current_user_id

router = APIRouter()
CurrentUserId = Annotated[UUID, Depends(get_current_user_id)]
DbSession = Annotated[AsyncSession, Depends(get_session)]
_PATH = "/{server_id}/channels/{channel_id}/role-overrides/{role_id}"
_ERRORS = {
    403: {"description": "Missing required permission"},
    404: {"description": "Server, channel or role not found"},
    409: {"description": "Channel permissions version conflict or exhausted"},
    422: {"description": "Invalid channel permission request"},
}


@router.get(_PATH, response_model=ChannelRoleOverrideResponse, responses=_ERRORS)
async def read_override_endpoint(
    server_id: UUID,
    channel_id: UUID,
    role_id: UUID,
    user_id: CurrentUserId,
    session: DbSession,
    response: Response,
) -> ChannelRoleOverrideResponse:
    """Read complete current rules; an empty pair means inheritance."""
    result = await read_channel_role_override(session, user_id, server_id, channel_id, role_id)
    response.headers["Cache-Control"] = "no-store"
    return result


@router.put(_PATH, response_model=ChannelRoleOverrideResponse, responses=_ERRORS)
async def replace_override_endpoint(
    server_id: UUID,
    channel_id: UUID,
    role_id: UUID,
    body: ReplaceChannelRoleOverrideRequest,
    user_id: CurrentUserId,
    session: DbSession,
    response: Response,
) -> ChannelRoleOverrideResponse:
    """Return the coherent pair and revisions only after its transaction commits."""
    result = await replace_channel_role_override(
        session,
        user_id,
        server_id,
        channel_id,
        role_id,
        body,
    )
    response.headers["Cache-Control"] = "no-store"
    return result


@router.delete(_PATH, response_model=ChannelRoleOverrideResponse, responses=_ERRORS)
async def clear_override_endpoint(
    server_id: UUID,
    channel_id: UUID,
    role_id: UUID,
    body: ClearChannelRoleOverrideRequest,
    user_id: CurrentUserId,
    session: DbSession,
    response: Response,
) -> ChannelRoleOverrideResponse:
    """Clear against the current revision without resetting its persistent counter."""
    request = ReplaceChannelRoleOverrideRequest(version=body.version, allow=[], deny=[])
    return await replace_override_endpoint(
        server_id,
        channel_id,
        role_id,
        request,
        user_id,
        session,
        response,
    )
