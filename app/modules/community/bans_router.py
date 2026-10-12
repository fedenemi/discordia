"""Expose durable server bans through the existing Gateway identity boundary.

Transport validates command shape and translates retained audit state. The shared
moderation service owns permission, hierarchy, retry and transaction decisions;
HTTP success does not wait for asynchronous membership-removal consumers.
"""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response

from app.modules.community.deps import get_ban_service, get_current_user_id
from app.modules.community.moderation import ModerationService
from app.modules.community.schemas import (
    CreateServerBanRequest,
    ServerBanListQuery,
    ServerBanListResponse,
    ServerBanResponse,
)

router = APIRouter()
Actor = Annotated[UUID, Depends(get_current_user_id)]
Moderation = Annotated[ModerationService, Depends(get_ban_service)]


@router.get(
    "/{server_id}/bans",
    response_model=ServerBanListResponse,
    summary="List active server bans for current moderators",
    responses={
        403: {"description": "Missing required permission"},
        404: {"description": "Server ban unavailable"},
        422: {"description": "Invalid query or server ban list cursor"},
    },
)
async def list_server_bans_endpoint(
    server_id: UUID,
    query: Annotated[ServerBanListQuery, Query()],
    actor: Actor,
    moderation: Moderation,
    response: Response,
) -> ServerBanListResponse:
    """Return a fresh page; retained ban IDs feed the existing revocation endpoint."""
    bans, next_cursor = await moderation.list_bans(
        server_id, actor, limit=query.limit, cursor=query.cursor
    )
    response.headers["Cache-Control"] = "no-store"
    return ServerBanListResponse(
        server_id=server_id,
        bans=[ServerBanResponse.model_validate(ban) for ban in bans],
        next_cursor=next_cursor,
    )


@router.post(
    "/{server_id}/bans",
    response_model=ServerBanResponse,
    status_code=201,
    summary="Ban a current member and prevent invitation reentry",
    responses={
        200: {"description": "Exact command replay", "model": ServerBanResponse},
        403: {"description": "Missing required permission or target hierarchy"},
        404: {"description": "Server ban unavailable"},
        409: {"description": "Server ban command conflict"},
    },
)
async def apply_server_ban_endpoint(
    server_id: UUID,
    body: CreateServerBanRequest,
    actor: Actor,
    moderation: Moderation,
    response: Response,
) -> ServerBanResponse:
    """Acknowledge the committed ban or its retained exact replay, never delivery."""
    result, created = await moderation.apply_ban(
        server_id, actor, body.user_id, request_id=body.request_id, reason=body.reason
    )
    response.status_code = 201 if created else 200
    response.headers["Cache-Control"] = "no-store"
    return ServerBanResponse.model_validate(result)


@router.get(
    "/{server_id}/bans/{user_id}/current",
    response_model=ServerBanResponse,
    summary="Read a user's active server ban",
    responses={
        403: {"description": "Missing required permission"},
        404: {"description": "Server ban unavailable"},
    },
)
async def get_current_server_ban_endpoint(
    server_id: UUID,
    user_id: UUID,
    actor: Actor,
    moderation: Moderation,
    response: Response,
) -> ServerBanResponse:
    """Read audit state with current authority after target membership deletion."""
    result = await moderation.current_ban(server_id, actor, user_id)
    response.headers["Cache-Control"] = "no-store"
    return ServerBanResponse.model_validate(result)


@router.delete(
    "/{server_id}/bans/{ban_id}",
    response_model=ServerBanResponse,
    summary="Revoke one retained server ban without automatically rejoining",
    responses={
        403: {"description": "Missing required permission"},
        404: {"description": "Server ban unavailable"},
    },
)
async def revoke_server_ban_endpoint(
    server_id: UUID,
    ban_id: UUID,
    actor: Actor,
    moderation: Moderation,
    response: Response,
) -> ServerBanResponse:
    """Return committed revocation audit, including an authorized unchanged replay.

    Gateway supplies the actor and Servers rechecks current authority. The ban ID
    selects one retained record, so retrying never revokes a newer ban for that user.
    This acknowledgement grants no membership and awaits no downstream event.
    """
    result = await moderation.revoke_ban(server_id, actor, ban_id)
    response.headers["Cache-Control"] = "no-store"
    return ServerBanResponse.model_validate(result)
