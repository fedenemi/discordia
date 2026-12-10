"""Expose participant-only bounded DM reads under the existing Gateway message route.

Automatic personal live admission precedes dm.ready.v1. Clients establish it before
reading these snapshot pages, buffer live traffic and reconcile by ID and revision.
"""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from pymongo.errors import PyMongoError
from starlette.requests import HTTPConnection

from app.modules.messages.deps import get_current_user_id
from app.modules.messages.direct_schemas import (
    DirectActivityPage,
    DirectConversation,
    DirectConversationPage,
    DirectHistory,
)
from app.modules.messages.direct_service import DirectError, DirectService

router = APIRouter(prefix="/api/v1/messages/direct-conversations", tags=["direct messages"])


def get_direct_service(conn: HTTPConnection) -> DirectService:
    service = getattr(conn.app.state, "direct_service", None)
    if service is None:
        raise HTTPException(status_code=503, detail="unavailable")
    return service


def _http_error(error: DirectError | PyMongoError) -> HTTPException:
    code = error.code if isinstance(error, DirectError) else "unavailable"
    return HTTPException(
        status_code={"not_found": 404, "invalid_request": 422, "conflict": 409}.get(code, 503),
        detail=code,
    )


@router.get("/recent-activity", response_model=DirectActivityPage)
async def recent_activity(
    user: Annotated[UUID, Depends(get_current_user_id)],
    service: Annotated[DirectService, Depends(get_direct_service)],
    limit: Annotated[int, Query(ge=1, le=50)] = 25,
    cursor: UUID | None = None,
) -> DirectActivityPage:
    """Refresh metadata without claiming live catch-up or requiring personal socket admission."""
    try:
        return await service.recent_activity(user, limit, cursor)
    except (DirectError, PyMongoError) as error:
        raise _http_error(error) from error


@router.get("", response_model=DirectConversationPage)
async def conversations(
    user: Annotated[UUID, Depends(get_current_user_id)],
    service: Annotated[DirectService, Depends(get_direct_service)],
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    cursor: UUID | None = None,
) -> DirectConversationPage:
    try:
        return await service.store.conversations(user, limit, cursor)
    except (DirectError, PyMongoError) as error:
        raise _http_error(error) from error


@router.get("/with/{user_id}", response_model=DirectConversation)
async def conversation_with_user(
    user_id: UUID,
    user: Annotated[UUID, Depends(get_current_user_id)],
    service: Annotated[DirectService, Depends(get_direct_service)],
) -> DirectConversation:
    try:
        return await service.with_user(user, user_id)
    except (DirectError, PyMongoError) as error:
        raise _http_error(error) from error


@router.get("/{conversation_id}/messages", response_model=DirectHistory)
async def history(
    conversation_id: UUID,
    user: Annotated[UUID, Depends(get_current_user_id)],
    service: Annotated[DirectService, Depends(get_direct_service)],
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    after: Annotated[str, Query(pattern=r"^(0|[1-9][0-9]{0,18})$")] = "0",
    through: Annotated[str | None, Query(pattern=r"^(0|[1-9][0-9]{0,18})$")] = None,
) -> DirectHistory:
    """Keep cursor strings exact; reject overflow before any database comparison."""
    try:
        upper = int(through) if through is not None else None
        if int(after) > 9223372036854775807 or (upper is not None and upper > 9223372036854775807):
            raise DirectError("invalid_request")
        return await service.history(user, conversation_id, int(after), upper, limit)
    except (DirectError, PyMongoError) as error:
        raise _http_error(error) from error
