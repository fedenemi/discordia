"""Transport contracts for attachment reservations and message references.

The authenticated identity is supplied by Gateway, never by this payload. A
reservation identifies one message attempt and one destination so a later
send can reject a reference copied from another user, conversation or attempt.
"""

from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
MAX_ATTACHMENTS_PER_MESSAGE = 5
EXTENSIONS = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "application/pdf": "pdf",
}


class AttachmentReservation(BaseModel):
    """Describe one immutable file before its bounded binary upload."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    id: UUID
    client_message_id: UUID
    channel_id: UUID | None = None
    recipient_id: UUID | None = None
    filename: str = Field(min_length=1, max_length=255)
    content_type: Literal["image/jpeg", "image/png", "image/webp", "application/pdf"]
    size: int = Field(strict=True, ge=1, le=MAX_ATTACHMENT_BYTES)
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")

    @field_validator("filename")
    @classmethod
    def validate_filename(cls, value: str) -> str:
        """Keep names safe for display and content-disposition headers."""
        if value in {".", ".."} or any(
            ord(char) < 32 or char in "/\\" or ord(char) == 127 for char in value
        ):
            raise ValueError("Invalid attachment filename")
        return value

    @model_validator(mode="after")
    def validate_destination(self) -> "AttachmentReservation":
        """Bind an upload to exactly one channel or direct-message recipient."""
        if (self.channel_id is None) == (self.recipient_id is None):
            raise ValueError("Provide exactly one attachment destination")
        return self


class AttachmentReference(BaseModel):
    """Expose a message attachment through the authenticated download route."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    id: UUID
    filename: str
    content_type: Literal["image/jpeg", "image/png", "image/webp", "application/pdf"]
    size: int = Field(ge=1, le=MAX_ATTACHMENT_BYTES)
    url: str


class AttachmentMessageInput(BaseModel):
    """Validate send input jointly so files may replace text, but empty sends cannot.

    Edits cannot use this shape: whether empty text is allowed depends on the
    attachments already committed on the target message, checked transactionally.
    """

    content: str = Field(default="", strict=True, max_length=2000)
    attachment_ids: list[UUID] = Field(default_factory=list, max_length=5)

    @model_validator(mode="after")
    def validate_message_input(self):
        """Reject duplicate references and empty attempts before persistence."""
        if "\x00" in self.content:
            raise ValueError("Message content cannot contain null bytes")
        if not self.content.strip() and not self.attachment_ids:
            raise ValueError(
                "Message content cannot be empty or consist only of whitespace without attachments"
            )
        if len(set(self.attachment_ids)) != len(self.attachment_ids):
            raise ValueError("Duplicate attachment references")
        if not self.content.strip():
            object.__setattr__(self, "content", "")
        return self


def validate_edit_text(value: str) -> str:
    """Allow empty edits at transport; persistence checks the stored attachments.

    Normalize insignificant text to the same empty string used by attachment-only
    creation. Null bytes remain invalid regardless of attachment presence.
    """
    if "\x00" in value:
        raise ValueError("Message content cannot contain null bytes")
    return value if value.strip() else ""
