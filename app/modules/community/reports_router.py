"""Expose member report creation and moderator review through Gateway identity."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response

from app.modules.community.deps import get_current_user_id, get_moderation_report_service
from app.modules.community.report_schemas import (
    CreateModerationReportRequest,
    MessageReportTargetRequest,
    ModerationReportListQuery,
    ModerationReportListResponse,
    ModerationReportResponse,
    ResolveModerationReportRequest,
)
from app.modules.community.reports import (
    CreateMessageReport,
    CreateUserReport,
    ModerationReportService,
)

router = APIRouter()
Actor = Annotated[UUID, Depends(get_current_user_id)]
Reports = Annotated[ModerationReportService, Depends(get_moderation_report_service)]


@router.post(
    "/{server_id}/moderation/reports",
    response_model=ModerationReportResponse,
    status_code=201,
    summary="Report a current server member or an accessible server message",
    responses={
        200: {"description": "Exact command replay", "model": ModerationReportResponse},
        404: {"description": "Moderation report target unavailable"},
        409: {"description": "Request identity conflict or target already pending"},
        422: {"description": "Invalid report request or self target"},
        503: {"description": "Message target validation unavailable"},
    },
)
async def create_moderation_report_endpoint(
    server_id: UUID,
    body: CreateModerationReportRequest,
    actor: Actor,
    reports: Reports,
    response: Response,
) -> ModerationReportResponse:
    """Acknowledge only a committed report or a retained exact retry."""
    if isinstance(body.target, MessageReportTargetRequest):
        command = CreateMessageReport(
            request_id=body.request_id,
            channel_id=body.target.channel_id,
            message_id=body.target.message_id,
            reason=body.reason,
        )
    else:
        command = CreateUserReport(
            request_id=body.request_id,
            user_id=body.target.user_id,
            reason=body.reason,
        )
    result, created = await reports.create(server_id, actor, command)
    response.status_code = 201 if created else 200
    response.headers["Cache-Control"] = "no-store"
    return ModerationReportResponse.model_validate(result)


@router.get(
    "/{server_id}/moderation/reports",
    response_model=ModerationReportListResponse,
    summary="List current pending reports for authorized moderators",
    responses={
        403: {"description": "Missing required permission"},
        404: {"description": "Moderation reports unavailable"},
        422: {"description": "Invalid query or report cursor position"},
    },
)
async def list_moderation_reports_endpoint(
    server_id: UUID,
    query: Annotated[ModerationReportListQuery, Query()],
    actor: Actor,
    reports: Reports,
    response: Response,
) -> ModerationReportListResponse:
    """Return a fresh pending page after current authorization."""
    rows, next_cursor = await reports.list_pending(
        server_id,
        actor,
        limit=query.limit,
        cursor=query.cursor,
    )
    response.headers["Cache-Control"] = "no-store"
    return ModerationReportListResponse(
        server_id=server_id,
        reports=[ModerationReportResponse.model_validate(row) for row in rows],
        next_cursor=next_cursor,
    )


@router.patch(
    "/{server_id}/moderation/reports/{report_id}",
    response_model=ModerationReportResponse,
    summary="Mark one pending report as reviewed or dismissed",
    responses={
        403: {"description": "Missing required permission"},
        404: {"description": "Moderation report unavailable"},
        409: {"description": "Moderation report already resolved differently"},
        422: {"description": "Invalid report decision"},
    },
)
async def resolve_moderation_report_endpoint(
    server_id: UUID,
    report_id: UUID,
    body: ResolveModerationReportRequest,
    actor: Actor,
    reports: Reports,
    response: Response,
) -> ModerationReportResponse:
    """Return the first retained terminal decision without performing a sanction."""
    result = await reports.resolve(server_id, actor, report_id, body.status)
    response.headers["Cache-Control"] = "no-store"
    return ModerationReportResponse.model_validate(result)
