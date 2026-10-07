"""Schemas for external integration request and response contracts."""

from datetime import UTC, datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator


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


class ServerAccessChangedPayload(BaseModel):
    """Describe the suspension state published by Servers for one community."""

    model_config = ConfigDict(frozen=True, extra="ignore")

    server_id: UUID
    access_version: int = Field(gt=0)
    suspended: bool
    actor_user_id: UUID
    acted_at: datetime

    @field_validator("acted_at")
    @classmethod
    def validate_acted_at(cls, value: datetime) -> datetime:
        """Reject naive timestamps from the shared event wire."""
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError("acted_at must be timezone-aware")
        return value.astimezone(UTC)


class ServerAccessChangedEventEnvelope(BaseModel):
    """Validate the versioned suspension event produced by Servers."""

    model_config = ConfigDict(frozen=True, extra="ignore")

    id: UUID
    type: Literal["servers.access_changed.v1"] = "servers.access_changed.v1"
    occurred_at: datetime
    payload: ServerAccessChangedPayload

    @field_validator("occurred_at")
    @classmethod
    def validate_occurred_at(cls, value: datetime) -> datetime:
        """Reject naive envelope timestamps from the shared event wire."""
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError("occurred_at must be timezone-aware")
        return value.astimezone(UTC)
