"""Expose minimal mention discovery through the protected Servers Gateway prefix.

Transport validates query scope and uses only Gateway's trusted actor identity.
Application errors deliberately hide channel existence from callers who cannot
write; cursor errors never echo submitted data. Selection is not send authority.
"""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import get_session
from app.modules.community.deps import get_current_user_id
from app.modules.community.mention_options import (
    InvalidMentionOptionsCursorError,
    MentionOptionsUnavailableError,
    list_mention_options,
)
from app.modules.community.mention_options_schemas import MentionOptionsPage, MentionOptionsQuery

router = APIRouter()


@router.get(
    "/{server_id}/channels/{channel_id}/mention-options",
    response_model=MentionOptionsPage,
    summary="List visible user or permitted role mention options",
    description=(
        "Require current sending authority in a text channel on every page. User options "
        "are references enriched by App's profile reader; role options require mention_everyone "
        "or owner/administrator authority. This selector never authorizes a later message."
    ),
    responses={
        401: {"description": "Invalid Gateway or user identity"},
        404: {"description": "Mention options unavailable"},
        422: {"description": "Invalid mention options query or scoped cursor"},
    },
)
async def list_mention_options_endpoint(
    server_id: UUID,
    channel_id: UUID,
    query: Annotated[MentionOptionsQuery, Query()],
    user_id: Annotated[UUID, Depends(get_current_user_id)],
    session: Annotated[AsyncSession, Depends(get_session)],
    response: Response,
) -> MentionOptionsPage:
    """Translate expected policy failures without exposing resources or raw input."""
    try:
        page = await list_mention_options(
            session,
            user_id,
            server_id,
            channel_id,
            kind=query.kind,
            limit=query.limit,
            cursor=query.cursor,
        )
    except MentionOptionsUnavailableError as exc:
        raise HTTPException(status_code=404, detail="Mention options unavailable") from exc
    except InvalidMentionOptionsCursorError as exc:
        raise HTTPException(status_code=422, detail="Invalid mention options cursor") from exc
    response.headers["Cache-Control"] = "no-store"
    return page
