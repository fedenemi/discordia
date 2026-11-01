"""Define strict public transport models for moderation audit reads."""

from typing import Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StrictStr


class ModerationAuditQuery(BaseModel):
    """Bound each current audit observation and reject unknown query inputs."""

    model_config = ConfigDict(extra="forbid")

    limit: int = Field(default=50, ge=1, le=100)
    cursor: StrictStr | None = Field(default=None, min_length=22, max_length=22)


class ModerationAuditEntryResponse(BaseModel):
    """Expose stable identities without profiles, content, reasons, or broker facts."""

    model_config = ConfigDict(extra="forbid", from_attributes=True)

    id: UUID
    action: Literal[
        "member_muted",
        "member_mute_revoked",
        "user_banned",
        "user_ban_revoked",
        "message_deleted_by_moderator",
    ]
    actor_user_id: UUID
    target_user_id: UUID
    occurred_at: AwareDatetime
    channel_id: UUID | None
    message_id: UUID | None


class ModerationAuditPageResponse(BaseModel):
    """Return one newest-first page from the requested server."""

    model_config = ConfigDict(extra="forbid")

    server_id: UUID
    entries: list[ModerationAuditEntryResponse] = Field(max_length=100)
    next_cursor: str | None
