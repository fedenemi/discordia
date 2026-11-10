"""Expose a minimal authenticated common-community page through Gateway.

Gateway provides the observer identity; query data cannot select another viewer.
The application owns current-pair policy. Transport returns only public server
identity fields and safe non-cacheable errors, without inferring Users state.
"""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import get_session
from app.modules.community.deps import get_current_user_id
from app.modules.community.mutual_servers import (
    ListMutualServers,
    MutualServersRequestError,
    MutualServersUnavailableError,
)
from app.modules.community.mutual_servers_repository import SqlAlchemyMutualServersRepository

router = APIRouter(prefix="/api/v1/servers/mutual", tags=["servers"])


class MutualServersQuery(BaseModel):
    model_config = ConfigDict(extra="forbid")
    limit: int = Field(default=25, ge=1, le=50)
    cursor: UUID | None = None


class MutualServerResponse(BaseModel):
    id: UUID
    name: str
    icon_url: str | None


class MutualServersResponse(BaseModel):
    servers: list[MutualServerResponse]
    next_cursor: UUID | None


def get_mutual_servers_service(
    session: Annotated[AsyncSession, Depends(get_session)],
) -> ListMutualServers:
    return ListMutualServers(SqlAlchemyMutualServersRepository(session))


@router.get("/{target_user_id}", response_model=MutualServersResponse)
async def get_mutual_servers(
    target_user_id: UUID,
    query: Annotated[MutualServersQuery, Query()],
    viewer: Annotated[UUID, Depends(get_current_user_id)],
    service: Annotated[ListMutualServers, Depends(get_mutual_servers_service)],
    response: Response,
) -> MutualServersResponse:
    """Return a bounded current intersection for the trusted observer and target.

    Current membership and community state remain application policy, not a
    cached authorization grant. Invalid anchors require a fresh page; dependency
    failures are explicit503 rather than a fabricated empty or account404.
    """
    response.headers["Cache-Control"] = "no-store"
    try:
        page = await service.get(viewer, target_user_id, query.limit, query.cursor)
    except MutualServersRequestError:
        raise HTTPException(
            422, "Invalid mutual servers request", headers={"Cache-Control": "no-store"}
        ) from None
    except MutualServersUnavailableError:
        raise HTTPException(
            503, "Could not read mutual servers", headers={"Cache-Control": "no-store"}
        ) from None
    return MutualServersResponse(
        servers=[
            MutualServerResponse(id=row.id, name=row.name, icon_url=row.icon_url)
            for row in page.servers
        ],
        next_cursor=page.next_cursor,
    )
