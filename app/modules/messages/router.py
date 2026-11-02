"""Expose the HTTP boundary for message commands and channel history."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status

from app.integrations.channel_access import (
    ChannelAccessVerifier,
    get_channel_access_verifier,
)
from app.modules.messages.deps import (
    get_current_user_id,
    get_message_search_service,
    get_message_service,
)
from app.modules.messages.schemas import ChannelHistoryResponse
from app.modules.messages.search import MessageSearchService, SearchAccessDenied, SearchUnavailable
from app.modules.messages.search_schemas import (
    InvalidSearchCursor,
    MessageSearchQuery,
    MessageSearchResponse,
)
from app.modules.messages.service import MessageService

router = APIRouter(tags=["messages"])


@router.get(
    "/api/v1/messages/servers/{server_id}/search",
    response_model=MessageSearchResponse,
    summary="Search currently accessible server messages by literal text and author",
    responses={
        401: {"description": "Invalid identity"},
        403: {"description": "Access denied"},
        422: {"description": "Invalid criteria or cursor"},
        503: {"description": "Search temporarily unavailable"},
    },
)
async def search_server_messages(
    server_id: UUID,
    response: Response,
    user_id: Annotated[UUID, Depends(get_current_user_id)],
    service: Annotated[MessageSearchService, Depends(get_message_search_service)],
    query: Annotated[MessageSearchQuery, Query()],
) -> MessageSearchResponse:
    """Translate search policy failures without exposing provider or message details.

    Gateway supplies identity; the service applies fresh Servers authorization to
    every page. Query validation happens before MongoDB receives any filter values.
    """
    response.headers["Cache-Control"] = "no-store"
    try:
        return await service.search(user_id, server_id, query)
    except SearchAccessDenied as exc:
        raise HTTPException(
            status_code=403, detail="Access denied to server", headers={"Cache-Control": "no-store"}
        ) from exc
    except SearchUnavailable as exc:
        raise HTTPException(
            status_code=503,
            detail="Message search is unavailable",
            headers={"Cache-Control": "no-store"},
        ) from exc
    except InvalidSearchCursor as exc:
        raise HTTPException(
            status_code=422, detail="Invalid search cursor", headers={"Cache-Control": "no-store"}
        ) from exc


@router.get(
    "/api/v1/messages/channels/{channel_id}",
    response_model=ChannelHistoryResponse,
    status_code=status.HTTP_200_OK,
    summary="Retrieve chronological channel message history",
)
@router.get(
    "/api/v1/channels/{channel_id}/messages",
    response_model=ChannelHistoryResponse,
    status_code=status.HTTP_200_OK,
    include_in_schema=False,
)
async def get_channel_history(
    channel_id: UUID,
    response: Response,
    user_id: Annotated[UUID, Depends(get_current_user_id)],
    verifier: Annotated[ChannelAccessVerifier, Depends(get_channel_access_verifier)],
    service: Annotated[MessageService, Depends(get_message_service)],
    before: Annotated[
        int | None,
        Query(
            ge=1,
            description="Sequence cursor to fetch older messages before this sequence number.",
        ),
    ] = None,
    limit: Annotated[
        int,
        Query(
            ge=1,
            le=100,
            description="Maximum number of messages to return (1-100).",
        ),
    ] = 50,
) -> ChannelHistoryResponse:
    """Return chronological channel history with cursor-based pagination."""
    if not await verifier.can_view_channel(user_id, channel_id):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access denied to channel",
        )

    response.headers["Cache-Control"] = "no-store"
    return await service.get_channel_history(
        channel_id, before=before, limit=limit, user_id=user_id
    )
