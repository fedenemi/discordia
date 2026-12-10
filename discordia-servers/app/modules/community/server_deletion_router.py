"""Expose separate staff/owner deletion commands and private operation recovery."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import get_session
from app.modules.community.administration import AdministrativeActor
from app.modules.community.deps import get_administrative_actor, get_current_user_id
from app.modules.community.server_deletion import (
    delete_server,
    delete_server_as_owner,
    get_server_deletion,
)
from app.modules.community.server_deletion_repository import SqlAlchemyServerDeletionRepository
from app.modules.community.server_deletion_schemas import (
    DeleteServerRequest,
    OwnerServerDeletionResponse,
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


@router.post(
    "/{server_id}/deletion",
    response_model=OwnerServerDeletionResponse,
    status_code=status.HTTP_202_ACCEPTED,
    summary="Permanently delete a server as its current owner",
    description=(
        "Require current ownership of an unsuspended server and exact normalized name "
        "under the server mutation fence. Return committed local terminal acceptance; "
        "completed remote purge requires both consumer receipts. Only the retained "
        "requester may replay a terminal command, without another mutation."
    ),
    responses={
        401: {"description": "Invalid identity"},
        403: {"description": "Current owner required"},
        404: {"description": "Server or retained deletion inaccessible"},
        409: {"description": "Server name confirmation does not match"},
    },
)
async def delete_server_as_owner_endpoint(
    server_id: UUID,
    body: DeleteServerRequest,
    user_id: Annotated[UUID, Depends(get_current_user_id)],
    session: Annotated[AsyncSession, Depends(get_session)],
    response: Response,
) -> OwnerServerDeletionResponse:
    """Return local acceptance or requester-only replay using a lossless revision."""
    result = await delete_server_as_owner(
        SqlAlchemyServerDeletionRepository(session), user_id, server_id, body.confirm_server_name
    )
    response.headers["Cache-Control"] = "no-store"
    return result


@router.get(
    "/{server_id}/deletion",
    response_model=OwnerServerDeletionResponse,
    summary="Recover retained server deletion progress",
    description=(
        "Read without confirmation or mutation as the retained requester or current "
        "platform staff. No membership is needed after cleanup. A missing or "
        "inaccessible operation returns the same non-disclosing 404."
    ),
    responses={
        401: {"description": "Invalid user or staff identity"},
        404: {"description": "Server deletion not found"},
    },
)
async def get_server_deletion_endpoint(
    server_id: UUID,
    actor: Annotated[AdministrativeActor, Depends(get_administrative_actor)],
    session: Annotated[AsyncSession, Depends(get_session)],
    response: Response,
) -> OwnerServerDeletionResponse:
    """Expose the private operation without a name or per-consumer audit data."""
    result = await get_server_deletion(
        SqlAlchemyServerDeletionRepository(session), actor, server_id
    )
    response.headers["Cache-Control"] = "no-store"
    return result
