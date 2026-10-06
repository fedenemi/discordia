"""Internal HTTP transport for authoritative channel-access decisions.

This router is mounted separately from the public ``/servers`` routes. It has
no mutation routes: approved services receive current read-only decisions from
the Servers-owned membership, role, channel, and temporary moderation state.
"""

from typing import Annotated

from fastapi import APIRouter, Depends, status
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import get_session
from app.modules.community.deps import require_internal_service_credential
from app.modules.community.schemas import (
    ChannelAccessDecisionRequest,
    ChannelAccessDecisionResponse,
    ChannelVisibilityResponse,
)
from app.modules.community.service import get_channel_access_decision, get_channel_visibility

router = APIRouter(dependencies=[Depends(require_internal_service_credential)])
DbSession = Annotated[AsyncSession, Depends(get_session)]

_NO_STORE_HEADERS = {"Cache-Control": "no-store"}


@router.post(
    "/internal/v1/channel-access-decisions",
    response_model=ChannelAccessDecisionResponse | ChannelVisibilityResponse,
    status_code=status.HTTP_200_OK,
    summary="Provide an authenticated channel-access decision",
    responses={
        401: {"description": "Missing, invalid, or duplicate service credential"},
        404: {"description": "Resource is missing or inaccessible"},
        422: {"description": "Invalid or ambiguous request body"},
    },
)
async def channel_access_decision_endpoint(
    body: ChannelAccessDecisionRequest,
    session: DbSession,
) -> JSONResponse:
    """Return a safe decision body while keeping denied resources indistinguishable."""

    if body.channel_id is not None:
        response = await get_channel_access_decision(session, body)
    else:
        response = await get_channel_visibility(session, body)

    if response is None:
        return JSONResponse(
            status_code=status.HTTP_404_NOT_FOUND,
            content={"allowed": False},
            headers=_NO_STORE_HEADERS,
        )

    return JSONResponse(
        status_code=status.HTTP_200_OK,
        content=response.model_dump(mode="json"),
        headers=_NO_STORE_HEADERS,
    )
