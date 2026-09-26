"""Pydantic schemas for message commands and results."""

import re
from datetime import UTC, datetime
from typing import Literal
from uuid import UUID

from pydantic import AliasChoices, BaseModel, ConfigDict, Field, field_validator, model_validator


class SendMessageCommand(BaseModel):
    """Command payload to validate and persist a channel text message."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    server_id: UUID
    channel_id: UUID
    author_id: UUID
    client_message_id: UUID
    content: str = Field(min_length=1, max_length=2000)

    @field_validator("content")
    @classmethod
    def validate_content_non_empty(cls, value: str) -> str:
        """Ensure content contains no null bytes and has at least one non-whitespace character."""
        if "\x00" in value:
            raise ValueError("Message content cannot contain null bytes")
        if not re.search(r"\S", value):
            raise ValueError("Message content cannot be empty or consist only of whitespace")
        return value


class MessageResult(BaseModel):
    """Expose the current message state while preserving its creation position.

    Legacy rows lack mutation dates and read as active. A deleted row has no text,
    but remains visible to reconnect recovery so clients can advance their
    creation-sequence cursor without displaying the removed content.
    """

    model_config = ConfigDict(frozen=True, from_attributes=True, populate_by_name=True)

    id: UUID = Field(validation_alias=AliasChoices("id", "_id"))
    server_id: UUID
    channel_id: UUID
    author_id: UUID
    client_message_id: UUID
    sequence: int = Field(ge=1)
    content: str | None
    created_at: datetime
    revision: int = Field(default=0, ge=0)
    edited_at: datetime | None = None
    deleted_at: datetime | None = None

    @model_validator(mode="after")
    def validate_deletion_state(self) -> "MessageResult":
        """Reject states that expose deleted text or erase active text."""
        if (self.content is None) != (self.deleted_at is not None):
            raise ValueError("Deleted messages must have no content; active messages need content")
        if (self.edited_at is not None or self.deleted_at is not None) and self.revision == 0:
            raise ValueError("Mutated messages require a positive revision")
        if self.deleted_at is None and self.edited_at is None and self.revision != 0:
            raise ValueError("Unedited messages require revision zero")
        return self


class ChannelHistoryResponse(BaseModel):
    """Paginated chronological channel message history."""

    model_config = ConfigDict(frozen=True)

    items: list[MessageResult]
    has_more: bool
    next_cursor: int | None = None


class MessageCreatedNotificationPayload(BaseModel):
    """Describe the metadata-only message-created payload for external notifications."""

    model_config = ConfigDict(frozen=True)

    server_id: UUID
    channel_id: UUID
    message_id: UUID
    author_id: UUID
    sequence: str
    created_at: datetime


class ChannelHistoryDeletedNotificationPayload(BaseModel):
    """Describe the channel history deletion payload for external notifications."""

    model_config = ConfigDict(frozen=True)

    server_id: UUID
    channel_id: UUID
    deletion_event_id: UUID
    purged_at: datetime


class EventEnvelope[PayloadT](BaseModel):
    """Transport envelope shared by notification-domain events."""

    model_config = ConfigDict(frozen=True)

    id: UUID
    type: str
    occurred_at: datetime
    payload: PayloadT


class ChannelDeletedNotificationPayload(BaseModel):
    """Describe the incoming channel deletion payload from Servers."""

    model_config = ConfigDict(frozen=True, extra="ignore")

    channel_id: UUID
    server_id: UUID
    channel_name: str
    channel_kind: Literal["text", "voice"]
    access_version: int = Field(gt=0)
    requested_by_user_id: UUID
    requested_at: datetime

    @field_validator("requested_at")
    @classmethod
    def validate_requested_at(cls, value: datetime) -> datetime:
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError("requested_at must be timezone-aware")
        return value.astimezone(UTC)


class ChannelDeletedEventEnvelope(BaseModel):
    """Event envelope for servers.channel_deleted.v1."""

    model_config = ConfigDict(frozen=True, extra="ignore")

    id: UUID
    type: Literal["servers.channel_deleted.v1"] = "servers.channel_deleted.v1"
    occurred_at: datetime
    payload: ChannelDeletedNotificationPayload

    @field_validator("occurred_at")
    @classmethod
    def validate_occurred_at(cls, value: datetime) -> datetime:
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError("occurred_at must be timezone-aware")
        return value.astimezone(UTC)
