"""Define server-search input, minimal results, and continuation positions.

Search spans channels, so channel-local sequences cannot order the result set.
The opaque cursor retains a creation-date/UUID position and a criteria fingerprint;
it never carries channel grants and never replaces a fresh Servers decision.
"""

import base64
import binascii
import hashlib
import json
from datetime import UTC, datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator

from app.modules.messages.attachment_schemas import AttachmentReference


class InvalidSearchCursor(ValueError):
    """Reject malformed continuation separately from unexpected persistence failures."""


class MessageSearchQuery(BaseModel):
    """Validate criteria before authorization or persistence sees untrusted input."""

    model_config = ConfigDict(frozen=True, extra="forbid")
    q: str | None = Field(
        default=None,
        min_length=1,
        max_length=200,
        description=(
            "Trimmed literal substring, case-insensitive and accent-sensitive; "
            "text or author is required."
        ),
    )
    author_id: UUID | None = Field(
        default=None, description="Exact author UUID; combined with text using AND."
    )
    limit: int = Field(default=50, ge=1, le=100)
    cursor: str | None = Field(default=None, min_length=1, max_length=2048)

    @field_validator("q", mode="before")
    @classmethod
    def trim_text(cls, value: object) -> object:
        """Keep interior whitespace and literal characters meaningful."""
        return value.strip() if isinstance(value, str) else value

    @model_validator(mode="after")
    def require_criterion(self) -> "MessageSearchQuery":
        if self.q is None and self.author_id is None:
            raise ValueError("Provide text or an author")
        return self

    def fingerprint(self, server_id: UUID) -> str:
        """Bind continuation to its server and filters, independently of page size.

        This is a consistency check, not a signature or an authorization token.
        Forging a position can only move within the currently authorized query.
        """
        scope = [str(server_id), self.q, str(self.author_id) if self.author_id else None]
        return hashlib.sha256(json.dumps(scope, ensure_ascii=False).encode()).hexdigest()


class MessageSearchItem(BaseModel):
    model_config = ConfigDict(frozen=True, from_attributes=True, populate_by_name=True)

    id: UUID
    server_id: UUID
    channel_id: UUID
    author_id: UUID
    attachments: list[AttachmentReference] = Field(default_factory=list)
    content: str
    created_at: datetime
    edited_at: datetime | None = None
    revision: int = Field(default=0, ge=0)
    sequence: int = Field(ge=1)


class MessageSearchResponse(BaseModel):
    items: list[MessageSearchItem]
    has_more: bool = False
    next_cursor: str | None = None


class SearchPosition(BaseModel):
    """Represent an exclusive seek position, including ties at millisecond precision."""

    model_config = ConfigDict(frozen=True, extra="forbid")
    version: Literal[1] = 1
    scope: str = Field(pattern=r"^[0-9a-f]{64}$")
    created_at: datetime
    id: UUID

    @field_validator("created_at")
    @classmethod
    def require_utc_date(cls, value: datetime) -> datetime:
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError("Cursor date requires a timezone")
        value = value.astimezone(UTC)
        if value.microsecond % 1000:
            raise ValueError("Cursor date requires MongoDB millisecond precision")
        return value

    def encode(self) -> str:
        return base64.urlsafe_b64encode(self.model_dump_json().encode()).decode().rstrip("=")

    @classmethod
    def decode(cls, token: str, scope: str) -> "SearchPosition":
        """Reject malformed or cross-filter cursors before any database operation.

        The small encoded-size bound also applies to callers outside HTTP. UUID/date
        values are decoded as typed values, never interpreted as MongoDB operators.
        UTC conversion can overflow for offset dates at Python's calendar limits;
        those values are invalid input rather than an internal server failure.
        """
        try:
            if not token or len(token) > 2048:
                raise ValueError("Invalid cursor length")
            payload = base64.b64decode(
                token + "=" * (-len(token) % 4), altchars=b"-_", validate=True
            )
            position = cls.model_validate_json(payload)
            if position.scope != scope:
                raise ValueError("Cursor criteria mismatch")
            return position
        except (ValueError, ValidationError, binascii.Error, OverflowError) as exc:
            raise InvalidSearchCursor("Invalid search cursor") from exc
