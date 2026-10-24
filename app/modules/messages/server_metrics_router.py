"""Expose server-scoped metrics through the existing Gateway messages prefix."""

import asyncio
from datetime import date
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pymongo.errors import PyMongoError

from app.core.metrics import InvalidMetricPeriod, MetricsUnavailable
from app.integrations.channel_access import ChannelAccessUnavailable, get_channel_access_verifier
from app.modules.messages.deps import get_current_user_id
from app.modules.messages.exceptions import ServerStreamFencedError
from app.modules.messages.server_metrics import ServerMetricRepository, ServerMetricsResponse
from app.modules.messages.server_metrics_service import (
    ServerMetricDenied,
    read_server_metrics,
    record_server_activity,
)

router = APIRouter(prefix="/api/v1/messages/servers", tags=["server metrics"])
HEADERS = {"Cache-Control": "no-store"}
Actor = Annotated[UUID, Depends(get_current_user_id)]


async def _execute(request, actor, server_id, start=None, end=None, *, activity=False):
    """Bound authorization plus database work and translate only expected failures."""
    repository = ServerMetricRepository(
        request.app.state.mongo_database, request.app.state.mongo_client
    )
    verifier = get_channel_access_verifier()
    try:
        async with asyncio.timeout(5):
            if activity:
                return await record_server_activity(repository, verifier, actor, server_id)
            return await read_server_metrics(repository, verifier, actor, server_id, start, end)
    except ServerMetricDenied as exc:
        raise HTTPException(exc.status, "Server metrics access denied", headers=HEADERS) from exc
    except InvalidMetricPeriod as exc:
        raise HTTPException(422, "Invalid UTC metric period", headers=HEADERS) from exc
    except ServerStreamFencedError as exc:
        raise HTTPException(404, "Server not found", headers=HEADERS) from exc
    except (MetricsUnavailable, ChannelAccessUnavailable, PyMongoError, TimeoutError) as exc:
        raise HTTPException(503, "Metrics unavailable", headers=HEADERS) from exc


@router.get("/{server_id}/metrics", response_model=ServerMetricsResponse)
async def metrics(
    request: Request,
    response: Response,
    actor: Actor,
    server_id: UUID,
    start_date: date | None = None,
    end_date: date | None = None,
):
    """Return exact period totals and bounded daily series after current authorization."""
    response.headers.update(HEADERS)
    return await _execute(request, actor, server_id, start_date, end_date)


@router.post("/{server_id}/activity", status_code=204)
async def activity(request: Request, actor: Actor, server_id: UUID):
    """Record a bodyless, idempotent observation for the Gateway-authenticated member."""
    if await request.body():
        raise HTTPException(422, "Activity request must be bodyless", headers=HEADERS)
    await _execute(request, actor, server_id, activity=True)
    return Response(status_code=204, headers=HEADERS)
