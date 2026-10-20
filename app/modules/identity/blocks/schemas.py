"""Define bounded public block views and the private contact decision contract."""

from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field


class UserBlockListQuery(BaseModel):
    """Bound each live page without exposing an unbounded relationship set."""

    model_config = ConfigDict(extra="forbid")

    limit: int = Field(default=50, ge=1, le=100)
    cursor: UUID | None = None


class BlockedUserSummary(BaseModel):
    """Return only the identity needed to render the caller's own block list."""

    user_id: UUID
    blocked_at: AwareDatetime


class UserBlockListResponse(BaseModel):
    blocks: list[BlockedUserSummary]
    next_cursor: UUID | None


class UserBlockStateResponse(BaseModel):
    blocked: bool


class ContactDecisionRequest(BaseModel):
    """Ask whether one account may initiate private contact with another."""

    model_config = ConfigDict(extra="forbid")

    initiator_user_id: UUID
    recipient_user_id: UUID


class ContactDecisionResponse(BaseModel):
    allowed: bool
