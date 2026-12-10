"""Expose status reads and staff commands through the existing Gateway trust boundary.

No route is public bootstrap. Reads require a current authenticated identity;
commands reuse strict staff-header parsing and application-level authorization.
Known storage failures become safe unavailable responses, never a healthy snapshot.
"""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.gateway_auth import get_authenticated_user_id
from app.db.session import get_session
from app.modules.identity.administration.router import get_administrative_actor
from app.modules.identity.administration.service import AdministrativeActor
from app.modules.platform_status.repository import SqlAlchemyIncidentRepository
from app.modules.platform_status.schemas import Incident, PublishIncident, StatusSnapshot
from app.modules.platform_status.service import (
    IncidentConflict,
    IncidentNotFound,
    publish_incident,
    resolve_incident,
)

router = APIRouter(prefix="/api/v1/platform-status", tags=["platform status"])


def get_repository(session: Annotated[AsyncSession, Depends(get_session)]):
    return SqlAlchemyIncidentRepository(session)


async def safe_result(operation):
    """Translate expected failures without revealing database internals or incident input."""
    try:
        return await operation
    except IncidentConflict as error:
        raise HTTPException(
            409, "Publication ID already used", headers={"Cache-Control": "no-store"}
        ) from error
    except IncidentNotFound as error:
        raise HTTPException(
            404, "Incident not found", headers={"Cache-Control": "no-store"}
        ) from error
    except SQLAlchemyError as error:
        raise HTTPException(
            503, "Platform status unavailable", headers={"Cache-Control": "no-store"}
        ) from error


@router.get("", response_model=StatusSnapshot)
async def read_status(
    response: Response,
    _user: Annotated[UUID, Depends(get_authenticated_user_id)],
    repository: Annotated[SqlAlchemyIncidentRepository, Depends(get_repository)],
    cursor: UUID | None = None,
    limit: Annotated[int, Query(ge=1, le=50)] = 20,
):
    """Read current aggregate status plus an ascending-UUID page of active notices."""
    response.headers["Cache-Control"] = "no-store"
    return await safe_result(repository.snapshot(cursor, limit))


@router.post("/incidents", response_model=Incident, status_code=201)
async def publish(
    body: PublishIncident,
    response: Response,
    actor: Annotated[AdministrativeActor, Depends(get_administrative_actor)],
    repository: Annotated[SqlAlchemyIncidentRepository, Depends(get_repository)],
):
    """Publish or recover the same command; the service authorizes before persistence."""
    response.headers["Cache-Control"] = "no-store"
    return await safe_result(publish_incident(repository, actor, body))


@router.post("/incidents/{incident_id}/resolution", response_model=Incident)
async def resolve(
    incident_id: UUID,
    response: Response,
    actor: Annotated[AdministrativeActor, Depends(get_administrative_actor)],
    repository: Annotated[SqlAlchemyIncidentRepository, Depends(get_repository)],
):
    """Resolve once; an already resolved incident returns the original resolution."""
    response.headers["Cache-Control"] = "no-store"
    return await safe_result(resolve_incident(repository, actor, incident_id))
