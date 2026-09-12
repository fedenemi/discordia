"""HTTP transport for server creation and related operations."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, status
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import get_session
from app.modules.community.deps import get_current_user_id
from app.modules.community.schemas import CreateServerRequest, CreateServerResponse
from app.modules.community.service import create_server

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
