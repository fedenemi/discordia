"""Expose caller-owned block controls and the private contact policy decision."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request, Response
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.gateway_auth import get_authenticated_user_id
from app.db.session import get_session
from app.modules.identity.blocks.repository import SqlAlchemyUserBlockRepository
from app.modules.identity.blocks.schemas import (
    ContactDecisionRequest,
    ContactDecisionResponse,
    UserBlockListQuery,
    UserBlockListResponse,
    UserBlockStateResponse,
)
from app.modules.identity.blocks.service import (
    BlockTargetNotFoundError,
    InvalidUserBlockCursorError,
    SelfBlockError,
    block_user,
    decide_private_contact,
    get_user_block_state,
    list_user_blocks,
    unblock_user,
)

router = APIRouter(prefix="/api/v1/users/me/blocks", tags=["user blocks"])
internal_router = APIRouter(prefix="/internal/v1", tags=["internal contact policy"])


@router.get(
    "",
    response_model=UserBlockListResponse,
    summary="List users blocked by the current user",
    description=(
        "Return one live, newest-first page of the authenticated user's own block relations. "
        "Restart pagination if an anchor was unblocked."
    ),
    responses={401: {"description": "Invalid identity"}, 422: {"description": "Invalid query"}},
)
async def list_user_blocks_endpoint(
    query: Annotated[UserBlockListQuery, Query()],
    request: Request,
    session: Annotated[AsyncSession, Depends(get_session)],
    response: Response,
) -> UserBlockListResponse:
    result = await list_user_blocks(
        SqlAlchemyUserBlockRepository(session),
        blocker_user_id=get_authenticated_user_id(request),
        query=query,
    )
    response.headers["Cache-Control"] = "no-store"
    return result


@router.get(
    "/{target_user_id}",
    response_model=UserBlockStateResponse,
    summary="Read the current user's block state for one target",
    responses={401: {"description": "Invalid identity"}},
)
async def get_user_block_state_endpoint(
    target_user_id: UUID,
    request: Request,
    session: Annotated[AsyncSession, Depends(get_session)],
    response: Response,
) -> UserBlockStateResponse:
    result = await get_user_block_state(
        SqlAlchemyUserBlockRepository(session),
        blocker_user_id=get_authenticated_user_id(request),
        blocked_user_id=target_user_id,
    )
    response.headers["Cache-Control"] = "no-store"
    return result


@router.put(
    "/{target_user_id}",
    status_code=204,
    response_class=Response,
    summary="Block another user",
    description=(
        "Persist a directed block owned by the authenticated user. Repeated and concurrent "
        "requests are successful no-ops."
    ),
    responses={
        401: {"description": "Invalid identity"},
        404: {"description": "Target user not found"},
        422: {"description": "Invalid target or self-block"},
    },
)
async def block_user_endpoint(
    target_user_id: UUID,
    request: Request,
    session: Annotated[AsyncSession, Depends(get_session)],
) -> Response:
    await block_user(
        SqlAlchemyUserBlockRepository(session),
        blocker_user_id=get_authenticated_user_id(request),
        blocked_user_id=target_user_id,
    )
    return Response(status_code=204, headers={"Cache-Control": "no-store"})


@router.delete(
    "/{target_user_id}",
    status_code=204,
    response_class=Response,
    summary="Unblock another user",
    description="Remove a caller-owned block. Repeated requests are successful no-ops.",
    responses={401: {"description": "Invalid identity"}},
)
async def unblock_user_endpoint(
    target_user_id: UUID,
    request: Request,
    session: Annotated[AsyncSession, Depends(get_session)],
) -> Response:
    await unblock_user(
        SqlAlchemyUserBlockRepository(session),
        blocker_user_id=get_authenticated_user_id(request),
        blocked_user_id=target_user_id,
    )
    return Response(status_code=204, headers={"Cache-Control": "no-store"})


@internal_router.post(
    "/contact-decisions",
    response_model=ContactDecisionResponse,
    summary="Decide whether private contact may be initiated",
    description=(
        "Service-only policy check. Contact is denied exactly when the recipient has blocked "
        "the initiator; other admission rules remain with the consuming service."
    ),
    responses={401: {"description": "Invalid service credential"}},
)
async def decide_private_contact_endpoint(
    decision_request: ContactDecisionRequest,
    session: Annotated[AsyncSession, Depends(get_session)],
    response: Response,
) -> ContactDecisionResponse:
    result = await decide_private_contact(SqlAlchemyUserBlockRepository(session), decision_request)
    response.headers["Cache-Control"] = "no-store"
    return result


async def self_block_handler(_request: Request, _error: SelfBlockError) -> JSONResponse:
    return JSONResponse(
        status_code=422,
        content={"detail": "Cannot block your own account"},
        headers={"Cache-Control": "no-store"},
    )


async def block_target_not_found_handler(
    _request: Request, _error: BlockTargetNotFoundError
) -> JSONResponse:
    return JSONResponse(
        status_code=404,
        content={"detail": "User not found"},
        headers={"Cache-Control": "no-store"},
    )


async def invalid_user_block_cursor_handler(
    _request: Request, _error: InvalidUserBlockCursorError
) -> JSONResponse:
    return JSONResponse(
        status_code=422,
        content={"detail": "Invalid user block cursor"},
        headers={"Cache-Control": "no-store"},
    )
