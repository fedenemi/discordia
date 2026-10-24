"""Expose staff-only global identity metrics and non-cacheable embed grants.

Gateway ingress and canonical identity parsing are shared with account
administration. Service policy authorizes before either database reads or signing.
"""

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
from app.modules.identity.administration.router import get_administrative_actor
from app.modules.identity.administration.service import AdministrativeActor
from app.modules.identity.metrics.embed import DisabledEmbed, SignedEmbed, create_embed
from app.modules.identity.metrics.repository import ActivityMetricRepository

router = APIRouter(prefix="/api/v1/users/admin/metrics", tags=["metrics"])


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
async def get_activity_metric(
    request: Request,
    response: Response,
    actor: Annotated[AdministrativeActor, Depends(get_administrative_actor)],
    start_date: date | None = None,
    end_date: date | None = None,
) -> MetricResponse:
    """Translate only expected failures, without returning database exception details."""
    response.headers["Cache-Control"] = "no-store"
    try:
        return await read_metric(
            ActivityMetricRepository(request.app.state.session_factory),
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


@router.get(
    "/datadog-embed",
    response_model=DisabledEmbed | SignedEmbed,
    responses={
        401: {"description": "Invalid identity"},
        403: {"description": "Platform staff required"},
    },
)
async def get_datadog_embed(
    request: Request,
    response: Response,
    actor: Annotated[AdministrativeActor, Depends(get_administrative_actor)],
) -> dict:
    """Keep disabled configuration private to staff, exactly like enabled graphs."""
    response.headers["Cache-Control"] = "no-store"
    try:
        return create_embed(request.app.state.settings.datadog, actor.is_staff)
    except MetricStaffRequired as error:
        raise HTTPException(
            403, "Platform staff required", headers={"Cache-Control": "no-store"}
        ) from error
