"""Versioned private-message contracts, independent of server/channel identity.

Creation sequences are decimal strings on the wire. Tombstones retain their
position and revision so both HTTP recovery and live clients can reconcile them.
"""

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, PlainSerializer, field_validator, model_validator

from app.modules.messages.attachment_schemas import (
    AttachmentMessageInput,
    AttachmentReference,
    validate_edit_text,
)
from app.modules.messages.schemas import validate_message_content

Sequence = Annotated[int, Field(ge=0, le=9223372036854775807), PlainSerializer(str)]
RECENT_ACTIVITY_DAYS = 30


class DirectSend(AttachmentMessageInput):
    model_config = ConfigDict(extra="forbid", frozen=True)
    type: Literal["dm.send.v1"]
    recipient_id: UUID
    client_message_id: UUID


class DirectDelete(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    type: Literal["dm.delete.v1"]
    conversation_id: UUID
    message_id: UUID


class DirectEdit(DirectDelete):
    type: Literal["dm.edit.v1"]
    content: str = Field(strict=True, max_length=2000)

    @field_validator("content")
    @classmethod
    def validate_content(cls, value: str) -> str:
        return validate_edit_text(value)


class DirectMessage(BaseModel):
    model_config = ConfigDict(frozen=True)
    id: UUID
    conversation_id: UUID
    author_id: UUID
    recipient_id: UUID
    client_message_id: UUID
    sequence: Sequence = Field(ge=1)
    content: str | None
    created_at: datetime
    revision: int = Field(ge=0)
    edited_at: datetime | None = None
    deleted_at: datetime | None = None
    attachments: list[AttachmentReference] = Field(default_factory=list)

    @model_validator(mode="after")
    def validate_private_state(self):
        """Reject corrupt/tombstone-restoring broker states before private delivery."""
        if self.deleted_at is not None and self.attachments:
            raise ValueError("Deleted messages cannot expose attachments")
        if self.author_id == self.recipient_id:
            raise ValueError("private participants must differ")
        if (self.content is None) != (self.deleted_at is not None):
            raise ValueError("deleted messages must have no content")
        if self.content is not None:
            if not 0 <= len(self.content) <= 2000:
                raise ValueError("invalid private content length")
            if self.content or not self.attachments:
                validate_message_content(self.content)
        if (self.deleted_at is not None or self.edited_at is not None) and self.revision == 0:
            raise ValueError("mutated messages require a revision")
        return self


class DirectConversation(BaseModel):
    model_config = ConfigDict(frozen=True)
    id: UUID
    participants: tuple[UUID, UUID]
    created_at: datetime
    updated_at: datetime
    last_sequence: Sequence


class DirectHistory(BaseModel):
    items: list[DirectMessage]
    has_more: bool
    next_cursor: Sequence | None
    through: Sequence


class DirectConversationPage(BaseModel):
    items: list[DirectConversation]
    next_cursor: UUID | None


class DirectActivity(BaseModel):
    """Received creation metadata; private content and retry digests never enter this surface."""

    model_config = ConfigDict(frozen=True)
    id: UUID
    conversation_id: UUID
    author_id: UUID
    sequence: Sequence = Field(ge=1)
    created_at: datetime


class DirectActivityPage(BaseModel):
    items: list[DirectActivity] = Field(max_length=50)
    next_cursor: UUID | None
    lookback_days: int = RECENT_ACTIVITY_DAYS


class DirectEvent(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    type: Literal["dm.message_created.v1", "dm.message_updated.v1", "dm.message_deleted.v1"]
    message: DirectMessage
