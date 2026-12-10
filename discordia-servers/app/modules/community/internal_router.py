"""Internal HTTP transport for authoritative channel-access decisions.

This router is mounted separately from the public ``/servers`` routes. It has
no mutation routes: approved services receive current read-only decisions from
the Servers-owned membership, role, channel, and temporary moderation state.

Communications asks for a decision on every message, so these routes log at
Debug only: one Info line per decision would multiply the log volume without
recording a state change.
"""

import logging
from typing import Annotated

from fastapi import APIRouter, Depends, status
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import get_session
from app.modules.community.channel_mention_schemas import (
    ChannelMentionDecisionRequest,
    ChannelMentionDecisionResponse,
)
from app.modules.community.deps import require_internal_service_credential
from app.modules.community.live_events import (
    get_server_audience_decision,
    get_user_server_scopes,
)
from app.modules.community.live_schemas import (
    ServerAudienceDecisionRequest,
    ServerAudienceDecisionResponse,
    UserServerScopesRequest,
    UserServerScopesResponse,
)
from app.modules.community.schemas import (
    ChannelAccessDecisionRequest,
    ChannelAccessDecisionResponse,
    ChannelVisibilityResponse,
    ServerNavigationAccessRequest,
    ServerNavigationAccessResponse,
)
from app.modules.community.service import (
    get_channel_access_decision,
    get_channel_mention_decisions,
    get_channel_visibility,
    get_server_navigation_access_decision,
)

logger = logging.getLogger(__name__)
router = APIRouter(dependencies=[Depends(require_internal_service_credential)])
DbSession = Annotated[AsyncSession, Depends(get_session)]

_NO_STORE_HEADERS = {"Cache-Control": "no-store"}


@router.post(
    "/internal/v1/server-navigation-access-decisions",
    response_model=ServerNavigationAccessResponse,
    responses={404: {"description": "Server is missing or inaccessible"}},
)
async def server_navigation_access_decision_endpoint(
    body: ServerNavigationAccessRequest, session: DbSession
) -> JSONResponse:
    """Authorize invalidations independently of channel visibility.

    The shared runtime credential protects this decision from public callers.
    Missing, suspended, and nonmember resources share the same denial, while a
    current member with no roles can still watch for restoration of visibility.
    """
    response = await get_server_navigation_access_decision(session, body)
    logger.debug(
        "Navigation access decision server_id=%s user_id=%s allowed=%s",
        body.server_id,
        body.user_id,
        response is not None,
    )
    return JSONResponse(
        status_code=200 if response is not None else 404,
        content=response.model_dump(mode="json") if response else {"allowed": False},
        headers=_NO_STORE_HEADERS,
    )


@router.post(
    "/internal/v1/channel-access-decisions",
    response_model=ChannelAccessDecisionResponse | ChannelVisibilityResponse,
    status_code=status.HTTP_200_OK,
    summary="Provide an authenticated channel-access decision",
    responses={
        401: {"description": "Missing, invalid, or duplicate service credential"},
        404: {"description": "Resource is missing or inaccessible"},
        422: {"description": "Invalid or ambiguous request body"},
    },
)
async def channel_access_decision_endpoint(
    body: ChannelAccessDecisionRequest,
    session: DbSession,
) -> JSONResponse:
    """Return a safe decision body while keeping denied resources indistinguishable."""

    if body.channel_id is not None:
        response = await get_channel_access_decision(session, body)
    else:
        response = await get_channel_visibility(session, body)
    logger.debug(
        "Channel access decision channel_id=%s server_id=%s user_id=%s permission=%s allowed=%s",
        body.channel_id,
        body.server_id,
        body.user_id,
        body.permission,
        response is not None,
    )

    if response is None:
        return JSONResponse(
            status_code=status.HTTP_404_NOT_FOUND,
            content={"allowed": False},
            headers=_NO_STORE_HEADERS,
        )

    return JSONResponse(
        status_code=status.HTTP_200_OK,
        content=response.model_dump(mode="json"),
        headers=_NO_STORE_HEADERS,
    )


@router.post(
    "/internal/v1/channel-mention-decisions",
    response_model=ChannelMentionDecisionResponse,
    status_code=status.HTTP_200_OK,
    summary="Authorize mentions and resolve recipient users",
    responses={
        401: {"description": "Missing, invalid, or duplicate service credential"},
        404: {"description": "Channel is missing, foreign, or author cannot send"},
        422: {"description": "Invalid or ambiguous request body"},
    },
)
async def channel_mention_decisions_endpoint(
    body: ChannelMentionDecisionRequest,
    session: DbSession,
) -> JSONResponse:
    """Return evaluated mention decisions and distinct visible channel recipients.

    This read-only decision tells Communications which mentions the author may
    use and which channel members may receive them. An author who cannot send in
    the channel receives the standard 404 {"allowed": false}.
    """
    response = await get_channel_mention_decisions(session, body)
    logger.debug(
        "Channel mention decision channel_id=%s user_id=%s targets=%s allowed=%s",
        body.channel_id,
        body.user_id,
        len(body.targets),
        response is not None,
    )
    if response is None:
        return JSONResponse(
            status_code=status.HTTP_404_NOT_FOUND,
            content={"allowed": False},
            headers=_NO_STORE_HEADERS,
        )

    return JSONResponse(
        status_code=status.HTTP_200_OK,
        content=response.model_dump(mode="json"),
        headers=_NO_STORE_HEADERS,
    )


@router.post("/internal/v1/user-server-scopes", response_model=UserServerScopesResponse)
async def user_server_scopes_endpoint(
    body: UserServerScopesRequest, session: DbSession
) -> JSONResponse:
    """List the server scopes a newly identified session socket may receive.

    Communications supplies the Gateway-trusted user; the shared runtime
    credential keeps public callers from enumerating another user's memberships.
    The body holds identifiers and sequences only and is never cacheable.
    """
    response = await get_user_server_scopes(session, body)
    logger.debug("User server scopes user_id=%s servers=%s", body.user_id, len(response.servers))
    return JSONResponse(content=response.model_dump(mode="json"), headers=_NO_STORE_HEADERS)


@router.post(
    "/internal/v1/server-audience-decisions", response_model=ServerAudienceDecisionResponse
)
async def server_audience_decision_endpoint(
    body: ServerAudienceDecisionRequest, session: DbSession
) -> JSONResponse:
    """Decide at delivery time which connected members may receive a live event.

    Authorization stays here, with the data owner: Communications relays an
    administrative or channel-scoped payload only to the users this returns.
    An unknown, suspended or deleted server simply allows nobody.
    """
    response = await get_server_audience_decision(session, body)
    logger.debug(
        "Server audience decision server_id=%s candidates=%s allowed=%s",
        body.server_id,
        len(body.user_ids),
        len(response.allowed_user_ids),
    )
    return JSONResponse(content=response.model_dump(mode="json"), headers=_NO_STORE_HEADERS)
