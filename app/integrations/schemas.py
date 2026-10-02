"""Schemas for external integration request and response contracts."""

from uuid import UUID

from pydantic import BaseModel


class ChannelAccessDecisionRequest(BaseModel):
    """Payload sent to Servers for a current channel permission decision."""

    user_id: UUID
    channel_id: UUID
    server_id: UUID | None = None
    permission: str | None = None


class ChannelAccessDecisionResponse(BaseModel):
    """Response payload returned by Servers channel access endpoint."""

    allowed: bool
    server_id: UUID | None = None
    membership_id: UUID | None = None
    access_version: int | None = None
    text_channel: bool = True


class ChannelVisibilityResponse(BaseModel):
    """Aggregate current visible text channels for one server membership."""

    server_id: UUID
    membership_id: UUID
    access_version: int
    text_channel_ids: list[UUID]
    next_cursor: str | None = None
