"""Expose the terminal staff deletion command through the protected public API."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import get_session
from app.modules.community.administration import AdministrativeActor
from app.modules.community.deps import get_administrative_actor
from app.modules.community.server_deletion import delete_server
from app.modules.community.server_deletion_repository import SqlAlchemyServerDeletionRepository
from app.modules.community.server_deletion_schemas import (
    DeleteServerRequest,
    ServerDeletionResponse,
)

router = APIRouter()


@router.delete(
    "/{server_id}",
    response_model=ServerDeletionResponse,
    status_code=status.HTTP_202_ACCEPTED,
    summary="Permanently delete a server as platform staff",
    description=(
        "Require Gateway-confirmed staff identity and exact server-name confirmation. "
        "The server becomes inaccessible and its Servers-owned operational data is "
        "removed in the accepting transaction. A stable event coordinates cleanup by "
        "Communications and Notifications; retries return the same operation."
    ),
    responses={
        401: {"description": "Invalid identity"},
        403: {"description": "Platform staff required"},
        404: {"description": "Server not found"},
        409: {"description": "Server name confirmation does not match"},
    },
)
async def delete_server_endpoint(
    server_id: UUID,
    body: DeleteServerRequest,
    actor: Annotated[AdministrativeActor, Depends(get_administrative_actor)],
    session: Annotated[AsyncSession, Depends(get_session)],
    response: Response,
) -> ServerDeletionResponse:
    """Return only after the terminal local transaction commits."""
    result = await delete_server(
        SqlAlchemyServerDeletionRepository(session),
        actor,
        server_id,
        body.confirm_server_name,
    )
    response.headers["Cache-Control"] = "no-store"
    return result
