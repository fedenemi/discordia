"""Expose the HTTP boundary for message commands and channel history."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status

from app.integrations.channel_access import (
    ChannelAccessVerifier,
    get_channel_access_verifier,
)
from app.modules.messages.deps import get_current_user_id, get_message_service
from app.modules.messages.exceptions import (
    ChannelStreamFencedError,
    MessageValidationError,
)
from app.modules.messages.schemas import ChannelHistoryResponse
from app.modules.messages.service import MessageService

router = APIRouter(tags=["messages"])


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

    try:
        return await service.get_channel_history(channel_id, before=before, limit=limit)
    except ChannelStreamFencedError:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Channel not found or deleted",
        ) from None
    except MessageValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(exc),
        ) from exc
