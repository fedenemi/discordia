"""Pydantic schemas for message commands and results."""

import re
from datetime import datetime
from uuid import UUID

from pydantic import AliasChoices, BaseModel, ConfigDict, Field, field_validator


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
    """Represent an immutable persisted message returned by the service."""

    model_config = ConfigDict(frozen=True, from_attributes=True, populate_by_name=True)

    id: UUID = Field(validation_alias=AliasChoices("id", "_id"))
    server_id: UUID
    channel_id: UUID
    author_id: UUID
    client_message_id: UUID
    sequence: int = Field(ge=1)
    content: str
    created_at: datetime


class ChannelHistoryResponse(BaseModel):
    """Paginated chronological channel message history."""

    model_config = ConfigDict(frozen=True)

    items: list[MessageResult]
    has_more: bool
    next_cursor: int | None = None
