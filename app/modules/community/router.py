"""Public HTTP transport for community, invitation, and moderation operations."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request, Response, status
from fastapi.responses import JSONResponse
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import get_session
from app.modules.community.deps import (
    get_current_user_id,
    get_invitation_service,
    get_moderation_service,
)
from app.modules.community.invitations import InvitationService, InvitationUnavailableError
from app.modules.community.moderation import ModerationService
from app.modules.community.moderation_repository import SqlAlchemyModerationRepository
from app.modules.community.schemas import (
    ChannelDeletionResponse,
    ChannelDetailResponse,
    CreateChannelRequest,
    CreatedInvitationResponse,
    CreateInvitationRequest,
    CreateMemberMuteRequest,
    CreateServerRequest,
    CreateServerResponse,
    DeleteChannelRequest,
    InvitationJoinResponse,
    InvitationPageRequest,
    InvitationPageResponse,
    MemberMuteResponse,
    ModeratableMemberPageQuery,
    ModeratableMemberPageResponse,
    RedeemInvitationRequest,
    ServerListQuery,
    ServerListResponse,
    ServerNavigationResponse,
    UpdateChannelRequest,
)
from app.modules.community.service import (
    create_channel,
    create_server,
    delete_channel,
    get_server_navigation,
    list_member_servers,
    update_channel,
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
    "",
    response_model=ServerListResponse,
    summary="List the authenticated user's servers",
    description="Return one bounded page of servers with current membership.",
)
async def list_servers_endpoint(
    query: Annotated[ServerListQuery, Query()],
    user_id: CurrentUserId,
    session: DbSession,
    response: Response,
) -> ServerListResponse:
    """Keep private navigation data out of shared HTTP caches."""
    result = await list_member_servers(session, user_id, query.limit, query.cursor)
    response.headers["Cache-Control"] = "no-store"
    return result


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
    response: Response,
) -> ServerNavigationResponse:
    """Keep member navigation and its current permission hint out of caches."""
    result = await get_server_navigation(session, user_id, server_id)
    response.headers["Cache-Control"] = "no-store"
    return result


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
        403: {"description": "Missing required permission"},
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


@router.patch(
    "/{server_id}/channels/{channel_id}",
    response_model=ChannelDetailResponse,
    summary="Update channel metadata",
    description=(
        "Update a channel name and/or topic for an authorized member. "
        "The supplied version prevents silently overwriting a concurrent change."
    ),
    responses={
        403: {"description": "Missing required permission"},
        404: {"description": "Server or channel not found"},
        409: {"description": "Duplicate name or stale channel version"},
    },
)
async def update_channel_endpoint(
    server_id: UUID,
    channel_id: UUID,
    body: UpdateChannelRequest,
    user_id: CurrentUserId,
    session: DbSession,
) -> ChannelDetailResponse:
    """Update a channel after authorization and version validation."""
    return await update_channel(session, user_id, server_id, channel_id, body)


@router.delete(
    "/{server_id}/channels/{channel_id}",
    response_model=ChannelDeletionResponse,
    summary="Delete a channel",
    description=(
        "Fence a channel for deletion after explicit name confirmation and "
        "authorization.  The channel is removed immediately; asynchronous "
        "cleanup by downstream services is tracked via a retained tombstone."
    ),
    responses={
        403: {"description": "Missing required permission"},
        404: {"description": "Server or channel not found"},
        409: {"description": "Channel name confirmation does not match"},
    },
)
async def delete_channel_endpoint(
    server_id: UUID,
    channel_id: UUID,
    body: DeleteChannelRequest,
    user_id: CurrentUserId,
    session: DbSession,
) -> ChannelDeletionResponse:
    """Delete a channel after authorization and explicit confirmation."""
    return await delete_channel(session, user_id, server_id, channel_id, body)


Moderation = Annotated[ModerationService, Depends(get_moderation_service)]


async def list_moderatable_members(
    session: AsyncSession,
    user_id: UUID,
    server_id: UUID,
    limit: int,
    cursor: UUID | None,
) -> dict[str, object]:
    """Build the non-authoritative UI projection from current Servers authority.

    The route intentionally reconstructs the short-lived moderation service for
    this read so it shares the same authorization and hierarchy checks as writes.
    It returns only identifiers and effective-mute timing; profile names belong to
    Users and audit fields remain private to Servers moderation records.
    """
    members, next_cursor = await ModerationService(
        SqlAlchemyModerationRepository(session)
    ).list_members(server_id, user_id, limit, cursor)
    return {
        "members": [
            {
                "membership_id": member.membership_id,
                "user_id": member.user_id,
                "current_mute": (
                    {"id": member.current_mute.id, "expires_at": member.current_mute.expires_at}
                    if member.current_mute is not None
                    else None
                ),
            }
            for member in members
        ],
        "next_cursor": next_cursor,
    }


@router.get(
    "/{server_id}/moderation/members",
    response_model=ModeratableMemberPageResponse,
    summary="List current members the requester may temporarily moderate",
    responses={
        403: {"description": "Missing required permission"},
        404: {"description": "Member mute unavailable"},
    },
)
async def list_moderatable_members_endpoint(
    server_id: UUID,
    query: Annotated[ModeratableMemberPageQuery, Query()],
    user_id: CurrentUserId,
    session: DbSession,
    moderation: Moderation,
    response: Response,
) -> ModeratableMemberPageResponse:
    """Return one non-cacheable target page after current authorization rechecks."""
    del moderation
    result = await list_moderatable_members(session, user_id, server_id, query.limit, query.cursor)
    response.headers["Cache-Control"] = "no-store"
    return ModeratableMemberPageResponse.model_validate(result)


@router.post(
    "/{server_id}/members/{membership_id}/mutes",
    response_model=MemberMuteResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Temporarily restrict a member's send and speak permissions",
    responses={
        200: {"description": "Existing result for the same request identity"},
        403: {"description": "Missing required permission or hierarchy"},
        404: {"description": "Member mute unavailable"},
        409: {"description": "Member already has an active mute"},
        422: {"description": "Invalid request or expiry"},
    },
)
async def apply_member_mute_endpoint(
    server_id: UUID,
    membership_id: UUID,
    body: CreateMemberMuteRequest,
    user_id: CurrentUserId,
    moderation: Moderation,
    response: Response,
) -> MemberMuteResponse:
    """Return only after mute state, access version, and event intent commit."""
    result, created = await moderation.apply(
        server_id,
        user_id,
        membership_id,
        request_id=body.request_id,
        expires_at=body.expires_at,
        reason=body.reason,
    )
    response.status_code = 201 if created else 200
    response.headers["Cache-Control"] = "no-store"
    return MemberMuteResponse.model_validate(result)


@router.get(
    "/{server_id}/members/{membership_id}/mutes/current",
    response_model=MemberMuteResponse,
    summary="Read the member's current effective mute",
    responses={
        403: {"description": "Missing required permission or hierarchy"},
        404: {"description": "Member mute unavailable"},
    },
)
async def get_current_member_mute_endpoint(
    server_id: UUID,
    membership_id: UUID,
    user_id: CurrentUserId,
    moderation: Moderation,
    response: Response,
) -> MemberMuteResponse:
    """Recheck moderator authority and database-time expiry on every request."""
    result = await moderation.current(server_id, user_id, membership_id)
    response.headers["Cache-Control"] = "no-store"
    return MemberMuteResponse.model_validate(result)


@router.delete(
    "/{server_id}/members/{membership_id}/mutes/{mute_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Revoke one retained member mute",
    responses={
        403: {"description": "Missing required permission or hierarchy"},
        404: {"description": "Member mute unavailable"},
    },
)
async def revoke_member_mute_endpoint(
    server_id: UUID,
    membership_id: UUID,
    mute_id: UUID,
    user_id: CurrentUserId,
    moderation: Moderation,
) -> Response:
    """Acknowledge only a committed revoke or authorized idempotent replay."""
    await moderation.revoke(server_id, user_id, membership_id, mute_id)
    return Response(status_code=204, headers={"Cache-Control": "no-store"})


Invitations = Annotated[InvitationService, Depends(get_invitation_service)]


@router.post(
    "/invitations/redeem",
    response_model=InvitationJoinResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Join a server through a valid invitation",
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {
                "application/json": {"schema": RedeemInvitationRequest.model_json_schema()}
            },
        }
    },
)
async def redeem_invitation_endpoint(
    request: Request,
    user_id: CurrentUserId,
    invitations: Invitations,
    response: Response,
) -> InvitationJoinResponse:
    """Parse the secret without letting validation errors echo request input.

    FastAPI's default request-body error includes invalid input values, which
    could include this bearer. The explicit boundary returns the same safe error
    for malformed bodies as for unusable invitations. Success follows commit.
    """
    try:
        body = RedeemInvitationRequest.model_validate(await request.json())
    except (ValueError, UnicodeDecodeError, ValidationError):
        raise InvitationUnavailableError from None
    result = await invitations.redeem(user_id, body.token)
    response.status_code = 201 if result.joined else 200
    response.headers["Cache-Control"] = "no-store"
    return InvitationJoinResponse.model_validate(result)


@router.post(
    "/{server_id}/invitations",
    response_model=CreatedInvitationResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Create an invitation and reveal its link once",
)
async def create_invitation_endpoint(
    server_id: UUID,
    body: CreateInvitationRequest,
    user_id: CurrentUserId,
    invitations: Invitations,
    response: Response,
) -> CreatedInvitationResponse:
    """Return the committed link without caching or deriving its origin from this request."""
    result = await invitations.create(
        server_id,
        user_id,
        expires_at=body.expires_at,
        max_uses=body.max_uses,
    )
    response.headers["Cache-Control"] = "no-store"
    return CreatedInvitationResponse.model_validate(result)


@router.get(
    "/{server_id}/invitations",
    response_model=InvitationPageResponse,
    summary="List active invitations the caller may revoke",
)
async def list_invitations_endpoint(
    server_id: UUID,
    query: Annotated[InvitationPageRequest, Query()],
    user_id: CurrentUserId,
    invitations: Invitations,
    response: Response,
) -> InvitationPageResponse:
    """Expose a bounded metadata page, never a recoverable bearer or token hash."""
    result = await invitations.list_active(
        server_id,
        user_id,
        limit=query.limit,
        cursor=query.cursor,
    )
    response.headers["Cache-Control"] = "no-store"
    return InvitationPageResponse.model_validate(result)


@router.delete(
    "/{server_id}/invitations/{invitation_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Revoke an invitation without removing existing members",
)
async def revoke_invitation_endpoint(
    server_id: UUID,
    invitation_id: UUID,
    user_id: CurrentUserId,
    invitations: Invitations,
) -> Response:
    """Acknowledge only a committed revocation, including authorized repeated calls."""
    await invitations.revoke(server_id, user_id, invitation_id)
    return Response(status_code=204, headers={"Cache-Control": "no-store"})
