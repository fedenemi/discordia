"""Expose authenticated, metadata-only message decisions to trusted services.

The router delegates exact sequence and moderation-target reads to the message
application service. Service auth runs before JSON validation or database dependencies,
and malformed requests map to one generic response so supplied values and parser
internals are not reflected to the caller.
"""

from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from app.core.internal_service_auth import (
    CHANNEL_SEQUENCE_VALIDATION_PATH,
    INTERNAL_SERVICE_PATHS,
    MESSAGE_REPORT_TARGET_DECISION_PATH,
)
from app.modules.messages.deps import get_message_service
from app.modules.messages.schemas import (
    CommittedChannelSequenceValidationRequest,
    CommittedChannelSequenceValidationResponse,
    MessageReportTargetDecisionRequest,
    MessageReportTargetDecisionResponse,
)
from app.modules.messages.service import MessageService

router = APIRouter(tags=["internal messages"])


@router.post(
    CHANNEL_SEQUENCE_VALIDATION_PATH,
    response_model=CommittedChannelSequenceValidationResponse,
    status_code=200,
    summary="Validate an exact committed channel sequence",
    responses={
        409: {"description": "The exact message is not committed in an active channel stream."},
        422: {"description": "The request is malformed."},
    },
)
async def validate_committed_channel_sequence(
    payload: CommittedChannelSequenceValidationRequest,
    service: Annotated[MessageService, Depends(get_message_service)],
) -> Response:
    """Return a snapshot-scoped existence decision without reading message content.

    Notifications has already asked Servers whether the user may read the channel;
    this endpoint answers only whether the exact scoped message is committed. A
    successful decision is not a lease against a deletion fence committed later.
    """
    committed = await service.has_committed_channel_sequence(
        payload.server_id,
        payload.channel_id,
        int(payload.sequence),
    )
    if not committed:
        return JSONResponse(status_code=409, content={"committed": False})

    response = CommittedChannelSequenceValidationResponse(
        server_id=payload.server_id,
        channel_id=payload.channel_id,
        sequence=payload.sequence,
    )
    return JSONResponse(status_code=200, content=response.model_dump(mode="json"))


@router.post(
    MESSAGE_REPORT_TARGET_DECISION_PATH,
    response_model=MessageReportTargetDecisionResponse,
    status_code=200,
    summary="Validate an exact moderation-report message target",
    responses={
        404: {"description": "The exact active server message is unavailable."},
        422: {"description": "The request is malformed."},
    },
)
async def read_message_report_target(
    payload: MessageReportTargetDecisionRequest,
    service: Annotated[MessageService, Depends(get_message_service)],
) -> Response:
    """Return only stable author and creation metadata from one MongoDB snapshot."""
    target = await service.read_message_report_target(
        payload.server_id,
        payload.channel_id,
        payload.message_id,
    )
    if target is None:
        return JSONResponse(
            status_code=404,
            content={"detail": "message_report_target_not_found"},
        )
    return JSONResponse(status_code=200, content=target.model_dump(mode="json"))


async def validation_error_handler(
    request: Request,
    exception: RequestValidationError,
) -> Response:
    """Hide validation details for credential-protected metadata contracts.

    The typed request model still drives OpenAPI and runtime validation. Other
    Communications routes retain FastAPI's existing validation response; these routes
    return a stable generic 422 without echoing malformed identifiers or body values.
    """
    if request.url.path in INTERNAL_SERVICE_PATHS:
        return JSONResponse(status_code=422, content={"detail": "Invalid request"})
    return await request_validation_exception_handler(request, exception)
