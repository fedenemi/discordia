"""Expose staff investigation dossiers under the administrative Gateway prefix.

Gateway supplies the current user and Users-confirmed staff flag; the application
service authorizes before any lookup. Every response, including identity, staff,
validation and not-found errors, is non-cacheable because it describes private
moderation evidence.
"""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import get_session
from app.modules.community.administration import AdministrativeActor
from app.modules.community.deps import get_administrative_actor
from app.modules.community.investigation import (
    InvestigationServerNotFoundError,
    read_server_investigation,
    read_user_investigation,
)
from app.modules.community.investigation_repository import SqlAlchemyInvestigationRepository
from app.modules.community.investigation_schemas import (
    ServerInvestigationResponse,
    UserInvestigationResponse,
)

router = APIRouter(prefix="/api/v1/servers/admin", tags=["servers"])
Actor = Annotated[AdministrativeActor, Depends(get_administrative_actor)]
Session = Annotated[AsyncSession, Depends(get_session)]
ERRORS = {
    401: {"description": "Invalid identity"},
    403: {"description": "Platform staff required"},
    422: {"description": "Invalid identifier"},
}


@router.get(
    "/users/{user_id}/investigation",
    response_model=UserInvestigationResponse,
    summary="Read a user's community evidence for a staff investigation",
    description=(
        "Staff only. Returns up to 50 current memberships and the newest 20 reports received "
        "and moderation audit entries naming the user, across all servers. Unknown users "
        "return empty lists; Users owns account existence."
    ),
    responses=ERRORS,
)
async def read_user_investigation_endpoint(
    user_id: UUID, actor: Actor, session: Session, response: Response
) -> UserInvestigationResponse:
    """Delegate staff policy and bounded reads to the investigation service."""
    result = await read_user_investigation(
        SqlAlchemyInvestigationRepository(session), actor, user_id
    )
    response.headers["Cache-Control"] = "no-store"
    return result


@router.get(
    "/{server_id}/investigation",
    response_model=ServerInvestigationResponse,
    summary="Read a server's evidence for a staff investigation",
    description=(
        "Staff only. Returns server metadata, current member count and owner, plus the newest "
        "20 reports of any status and moderation audit entries. Suspended servers are "
        "included; deleted servers return 404."
    ),
    responses=ERRORS | {404: {"description": "Server not found"}},
)
async def read_server_investigation_endpoint(
    server_id: UUID, actor: Actor, session: Session, response: Response
) -> ServerInvestigationResponse:
    """Translate an absent server only after the service has authorized staff."""
    try:
        result = await read_server_investigation(
            SqlAlchemyInvestigationRepository(session), actor, server_id
        )
    except InvestigationServerNotFoundError as error:
        raise HTTPException(404, "Server not found") from error
    response.headers["Cache-Control"] = "no-store"
    return result
