"""Validate canonical staff identity before global Communications metric reads.

The existing Gateway credential authenticates ingress. A user-supplied staff flag
is never authority; Gateway replaces reserved headers after current Users checks.
"""

from datetime import date
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response

from app.core.metrics import (
    InvalidMetricPeriod,
    MetricResponse,
    MetricStaffRequired,
    MetricsUnavailable,
    read_metric,
)
from app.modules.messages.deps import get_current_user_id
from app.modules.messages.metrics import MessageMetricRepository

router = APIRouter(prefix="/api/v1/messages/admin/metrics", tags=["metrics"])


def get_staff_identity(
    request: Request,
    user_id: Annotated[UUID, Depends(get_current_user_id)],
    staff_header: Annotated[str | None, Header(alias="X-Discordia-Is-Staff")] = None,
) -> bool:
    """Reject duplicate, missing or noncanonical booleans after Gateway ingress."""
    if len(request.headers.getlist("X-Discordia-Is-Staff")) != 1 or staff_header not in {
        "true",
        "false",
    }:
        raise HTTPException(401, "Authentication required", headers={"Cache-Control": "no-store"})
    return staff_header == "true"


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
async def get_message_metric(
    request: Request,
    response: Response,
    is_staff: Annotated[bool, Depends(get_staff_identity)],
    start_date: date | None = None,
    end_date: date | None = None,
) -> MetricResponse:
    """Keep provider failure details away from public error bodies and logs."""
    response.headers["Cache-Control"] = "no-store"
    try:
        return await read_metric(
            MessageMetricRepository(request.app.state.mongo_database),
            is_staff,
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
