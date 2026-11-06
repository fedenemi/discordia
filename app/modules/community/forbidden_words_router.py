"""Expose public administration and credential-protected service reads."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import get_session
from app.modules.community.deps import get_current_user_id, require_internal_service_credential
from app.modules.community.forbidden_words import (
    ForbiddenWordsRequest,
    ForbiddenWordsResponse,
    read_words,
    save_words,
)

router = APIRouter()
DbSession = Annotated[AsyncSession, Depends(get_session)]
UserId = Annotated[UUID, Depends(get_current_user_id)]


@router.get("/api/v1/servers/{server_id}/forbidden-words")
async def read_public(
    server_id: UUID, user_id: UserId, session: DbSession
) -> ForbiddenWordsResponse:
    return await read_words(session, server_id, user_id)


@router.put("/api/v1/servers/{server_id}/forbidden-words")
async def write_public(
    server_id: UUID, body: ForbiddenWordsRequest, user_id: UserId, session: DbSession
) -> ForbiddenWordsResponse:
    return await save_words(session, server_id, user_id, body)


@router.get(
    "/internal/v1/servers/{server_id}/forbidden-words",
    dependencies=[Depends(require_internal_service_credential)],
)
async def read_internal(server_id: UUID, session: DbSession) -> ForbiddenWordsResponse:
    return await read_words(session, server_id, None)
