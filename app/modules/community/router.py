"""HTTP transport for server creation and related operations."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, status
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import get_session
from app.modules.community.deps import get_current_user_id
from app.modules.community.schemas import (
    ChannelDetailResponse,
    CreateChannelRequest,
    CreateServerRequest,
    CreateServerResponse,
    ServerNavigationResponse,
)
from app.modules.community.service import (
    create_channel,
    create_server,
    get_server_navigation,
)

router = APIRouter()

CurrentUserId = Annotated[UUID, Depends(get_current_user_id)]
DbSession = Annotated[AsyncSession, Depends(get_session)]


@router.post(
    "",
    response_model=CreateServerResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Create a new server",
    description=(
        "Atomically create a server with owner membership, default role "
        "with baseline permissions, and default text/voice channels. "
        "Idempotent via the client-supplied request_id."
    ),
)
async def create_server_endpoint(
    body: CreateServerRequest,
    user_id: CurrentUserId,
    session: DbSession,
) -> JSONResponse | CreateServerResponse:
    """Create a server or return the existing one for a duplicate request."""
    response, created = await create_server(session, user_id, body)

    if not created:
        return JSONResponse(
            status_code=status.HTTP_200_OK,
            content=response.model_dump(mode="json"),
        )

    return response


@router.get(
    "/{server_id}",
    response_model=ServerNavigationResponse,
    summary="Get accessible server navigation data",
    description=(
        "Return the server and channel data needed for navigation when the "
        "authenticated user is a current member."
    ),
    responses={404: {"description": "Server not found"}},
)
async def get_server_navigation_endpoint(
    server_id: UUID,
    user_id: CurrentUserId,
    session: DbSession,
) -> ServerNavigationResponse:
    """Return a member-visible server without turning the endpoint into discovery."""
    return await get_server_navigation(session, user_id, server_id)


@router.post(
    "/{server_id}/channels",
    response_model=ChannelDetailResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Create a new channel",
    description=(
        "Create text or voice channel metadata for an authorized member. "
        "Rejects invalid names, duplicate names within the same category scope, "
        "and unauthorized requests."
    ),
    responses={
        404: {"description": "Server or category not found"},
        409: {"description": "Channel name already exists in this scope"},
    },
)
async def create_channel_endpoint(
    server_id: UUID,
    body: CreateChannelRequest,
    user_id: CurrentUserId,
    session: DbSession,
) -> ChannelDetailResponse:
    """Create a channel within the specified server."""
    return await create_channel(session, user_id, server_id, body)
