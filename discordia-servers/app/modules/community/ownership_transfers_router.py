"""Expose ownership proposals through Gateway's trusted user identity boundary.

Transport validates strict bodies and maps committed service results to public audit.
The ownership service retains authorization, lifecycle, concurrency, and transaction
policy; HTTP success does not promise that the permission event was published or
consumed.
"""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Response

from app.modules.community.deps import (
    get_current_user_id,
    get_ownership_transfer_service,
)
from app.modules.community.ownership_transfer_schemas import (
    CreateOwnershipTransferRequest,
    OwnershipTransferResponse,
    ResolveOwnershipTransferRequest,
)
from app.modules.community.ownership_transfers import OwnershipTransferService

router = APIRouter()
Actor = Annotated[UUID, Depends(get_current_user_id)]
Transfers = Annotated[OwnershipTransferService, Depends(get_ownership_transfer_service)]


@router.post(
    "/{server_id}/ownership-transfers",
    response_model=OwnershipTransferResponse,
    status_code=201,
    summary="Propose ownership transfer to one current membership",
    responses={
        200: {
            "description": "Exact pending proposal replay",
            "model": OwnershipTransferResponse,
        },
        403: {"description": "Current owner required"},
        404: {"description": "Server or target member unavailable"},
        409: {"description": "Another ownership transfer is already pending"},
        422: {"description": "Invalid request or self-transfer"},
    },
)
async def propose_ownership_transfer(
    server_id: UUID,
    body: CreateOwnershipTransferRequest,
    actor: Actor,
    transfers: Transfers,
    response: Response,
) -> OwnershipTransferResponse:
    """Return the committed proposal or its exact checked replay."""
    result, created = await transfers.propose(server_id, actor, body.target_membership_id)
    response.status_code = 201 if created else 200
    response.headers["Cache-Control"] = "no-store"
    return OwnershipTransferResponse.model_validate(result)


@router.get(
    "/{server_id}/ownership-transfers/pending",
    response_model=OwnershipTransferResponse,
    summary="Read the current ownership proposal as one of its participants",
    responses={
        404: {"description": "Ownership transfer not found"},
        422: {"description": "Invalid request"},
    },
)
async def get_pending_ownership_transfer(
    server_id: UUID,
    actor: Actor,
    transfers: Transfers,
    response: Response,
) -> OwnershipTransferResponse:
    """Return only participant-visible, still-actionable pending audit."""
    result = await transfers.pending(server_id, actor)
    response.headers["Cache-Control"] = "no-store"
    return OwnershipTransferResponse.model_validate(result)


@router.put(
    "/{server_id}/ownership-transfers/{transfer_id}",
    response_model=OwnershipTransferResponse,
    summary="Accept or reject a pending ownership transfer",
    responses={
        404: {"description": "Ownership transfer not found"},
        409: {"description": "Ownership transfer is terminal or no longer actionable"},
        422: {"description": "Invalid request"},
    },
)
async def resolve_ownership_transfer(
    server_id: UUID,
    transfer_id: UUID,
    body: ResolveOwnershipTransferRequest,
    actor: Actor,
    transfers: Transfers,
    response: Response,
) -> OwnershipTransferResponse:
    """Return the committed terminal audit or an exact idempotent replay."""
    result = await transfers.resolve(server_id, actor, transfer_id, body.decision)
    response.headers["Cache-Control"] = "no-store"
    return OwnershipTransferResponse.model_validate(result)
