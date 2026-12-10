"""Expose server metrics and a private current-administrator decision.

Clients use Gateway identity; Communications uses the existing internal credential.
Neither caller can substitute global staff identity for community administration.
"""

import asyncio
from datetime import date
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from fastapi.responses import JSONResponse
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.metrics import InvalidMetricPeriod, MetricPeriod, MetricsUnavailable
from app.db.session import get_session
from app.db.transactions import read_only_repeatable_read
from app.modules.community.deps import get_current_user_id, require_internal_service_credential
from app.modules.community.schemas import ServerNavigationAccessRequest
from app.modules.community.server_metrics import ServerMetricsResponse, read_server_metrics
from app.modules.community.settings import require_settings_administrator

router = APIRouter(tags=["server metrics"])
Session = Annotated[AsyncSession, Depends(get_session)]
Actor = Annotated[UUID, Depends(get_current_user_id)]
HEADERS = {"Cache-Control": "no-store"}


@router.get("/api/v1/servers/{server_id}/metrics", response_model=ServerMetricsResponse)
async def server_metrics(
    server_id: UUID,
    session: Session,
    actor: Actor,
    response: Response,
    start_date: date | None = None,
    end_date: date | None = None,
) -> ServerMetricsResponse:
    """Bound owner reads and translate storage details into a safe unavailable error."""
    response.headers.update(HEADERS)
    try:
        period = MetricPeriod.resolve(start_date, end_date)
        async with asyncio.timeout(5):
            return await read_server_metrics(session, actor, server_id, period)
    except InvalidMetricPeriod as exc:
        raise HTTPException(422, "Invalid UTC metric period", headers=HEADERS) from exc
    except (SQLAlchemyError, TimeoutError, MetricsUnavailable) as exc:
        raise HTTPException(503, "Metrics unavailable", headers=HEADERS) from exc


@router.post(
    "/internal/v1/server-metrics-access-decisions",
    dependencies=[Depends(require_internal_service_credential)],
)
async def metrics_access(body: ServerNavigationAccessRequest, session: Session) -> JSONResponse:
    """Reuse current membership/owner/admin policy without exposing metric values.

    This is a snapshot, never a cached grant. Existing internal service authentication
    keeps client-supplied actor IDs outside this trust boundary.
    """
    try:
        async with asyncio.timeout(5), read_only_repeatable_read(session):
            await require_settings_administrator(session, body.user_id, body.server_id)
    except (SQLAlchemyError, TimeoutError) as exc:
        raise HTTPException(503, "Metrics unavailable", headers=HEADERS) from exc
    return JSONResponse({"allowed": True, "server_id": str(body.server_id)}, headers=HEADERS)
