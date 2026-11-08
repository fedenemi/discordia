"""Define strict public transport shapes for moderation reports."""

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StrictStr, field_validator


class UserReportTargetRequest(BaseModel):
    """Select another current member by stable user identity."""

    model_config = ConfigDict(extra="forbid")

    type: Literal["user"]
    user_id: UUID


class MessageReportTargetRequest(BaseModel):
    """Select one exact server-channel message without supplying its author."""

    model_config = ConfigDict(extra="forbid")

    type: Literal["message"]
    channel_id: UUID
    message_id: UUID


ReportTargetRequest = Annotated[
    UserReportTargetRequest | MessageReportTargetRequest,
    Field(discriminator="type"),
]


class CreateModerationReportRequest(BaseModel):
    """Carry retry identity, an exact target, and a normalized required reason."""

    model_config = ConfigDict(extra="forbid")

    request_id: UUID
    target: ReportTargetRequest
    reason: StrictStr

    @field_validator("reason")
    @classmethod
    def reason_must_be_safe_and_bounded(cls, value: str) -> str:
        """Trim presentation whitespace and reject empty, null, or oversized text."""
        if "\x00" in value:
            raise ValueError("Reason must not contain null bytes")
        normalized = value.strip()
        if not normalized:
            raise ValueError("Reason must not be blank")
        if len(normalized) > 500:
            raise ValueError("Reason must contain at most 500 characters")
        return normalized


class UserReportTargetResponse(BaseModel):
    """Return only the stable user target retained by Servers."""

    model_config = ConfigDict(extra="forbid", from_attributes=True)

    type: Literal["user"]
    user_id: UUID


class MessageReportTargetResponse(BaseModel):
    """Return content-free metadata captured from Communications."""

    model_config = ConfigDict(extra="forbid", from_attributes=True)

    type: Literal["message"]
    channel_id: UUID
    message_id: UUID
    author_user_id: UUID
    message_created_at: datetime


ReportTargetResponse = Annotated[
    UserReportTargetResponse | MessageReportTargetResponse,
    Field(discriminator="type"),
]


class ModerationReportResponse(BaseModel):
    """Expose retained report audit without profiles, account state, or content."""

    model_config = ConfigDict(extra="forbid", from_attributes=True)

    id: UUID
    server_id: UUID
    reporter_user_id: UUID
    request_id: UUID
    target: ReportTargetResponse
    reason: str
    status: Literal["pending", "reviewed", "dismissed"]
    created_at: datetime
    resolved_at: datetime | None
    resolved_by_user_id: UUID | None


class ModerationReportListQuery(BaseModel):
    """Bound pending-report discovery with a retained UUID ordering position."""

    model_config = ConfigDict(extra="forbid")

    limit: int = Field(default=50, ge=1, le=100)
    cursor: UUID | None = None


class ModerationReportListResponse(BaseModel):
    """Return a current pending page without promising a frozen catalog."""

    model_config = ConfigDict(extra="forbid")

    server_id: UUID
    reports: list[ModerationReportResponse]
    next_cursor: UUID | None


class ResolveModerationReportRequest(BaseModel):
    """Select one terminal review outcome without coupling another moderation action."""

    model_config = ConfigDict(extra="forbid")

    status: Literal["reviewed", "dismissed"]
