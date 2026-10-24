"""Expose global creation counts through the existing staff ingress boundary."""

from datetime import date
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, Response

from app.core.metrics import (
    InvalidMetricPeriod,
    MetricResponse,
    MetricStaffRequired,
    MetricsUnavailable,
    read_metric,
)
from app.modules.community.administration import AdministrativeActor
from app.modules.community.deps import get_administrative_actor
from app.modules.community.metrics import ServerMetricRepository

router = APIRouter(prefix="/api/v1/servers/admin/metrics", tags=["metrics"])


@router.get(
    "",
    response_model=MetricResponse,
    responses={
        401: {"description": "Invalid identity"},
        403: {"description": "Platform staff required"},
        422: {"description": "Invalid UTC metric period"},
        503: {"description": "Metrics unavailable"},
    },
)
async def get_server_metric(
    request: Request,
    response: Response,
    actor: Annotated[AdministrativeActor, Depends(get_administrative_actor)],
    start_date: date | None = None,
    end_date: date | None = None,
) -> MetricResponse:
    """Delegate staff authorization and use stable errors for expected failures."""
    response.headers["Cache-Control"] = "no-store"
    try:
        return await read_metric(
            ServerMetricRepository(request.app.state.session_factory),
            actor.is_staff,
            start_date,
            end_date,
        )
    except MetricStaffRequired as error:
        raise HTTPException(
            403, "Platform staff required", headers={"Cache-Control": "no-store"}
        ) from error
    except InvalidMetricPeriod as error:
        raise HTTPException(
            422, "Invalid UTC metric period", headers={"Cache-Control": "no-store"}
        ) from error
    except MetricsUnavailable as error:
        raise HTTPException(
            503, "Metrics unavailable", headers={"Cache-Control": "no-store"}
        ) from error
