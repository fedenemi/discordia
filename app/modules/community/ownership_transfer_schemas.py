"""Define the public ownership-transfer command and audit representations.

Clients identify the exact target membership incarnation and may choose only one of
the two public terminal decisions. Participant identities, lifecycle timestamps, and
automatic cancellation remain server-owned fields so transport input cannot claim
authority or manufacture audit history.
"""

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict


class CreateOwnershipTransferRequest(BaseModel):
    """Name the current membership incarnation that may receive ownership."""

    model_config = ConfigDict(extra="forbid")

    target_membership_id: UUID


class ResolveOwnershipTransferRequest(BaseModel):
    """Choose one client-controlled terminal result for a pending proposal."""

    model_config = ConfigDict(extra="forbid")

    decision: Literal["accepted", "rejected"]


class OwnershipTransferResponse(BaseModel):
    """Expose retained participants and lifecycle audit without mutation authority."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    server_id: UUID
    from_user_id: UUID
    to_user_id: UUID
    target_membership_id: UUID
    status: Literal["pending", "accepted", "rejected", "cancelled"]
    created_at: datetime
    resolved_at: datetime | None
