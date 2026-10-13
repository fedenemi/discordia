"""Define the administrative server deletion HTTP contract."""

from typing import Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator


class DeleteServerRequest(BaseModel):
    """Require the current server name before accepting a terminal command."""

    model_config = ConfigDict(extra="forbid")

    confirm_server_name: str = Field(min_length=1, max_length=100)

    @field_validator("confirm_server_name")
    @classmethod
    def normalize_confirmation(cls, value: str) -> str:
        """Trim transport whitespace while preserving the name's exact case."""
        if "\x00" in value:
            raise ValueError("Server name confirmation must not contain null bytes")
        stripped = value.strip()
        if not stripped:
            raise ValueError("Server name confirmation must not be blank")
        if not all(character.isprintable() for character in stripped):
            raise ValueError("Server name confirmation must contain printable text")
        return stripped


class ServerDeletionResponse(BaseModel):
    """Expose the stable operation identity and current two-owner completion state."""

    model_config = ConfigDict(extra="forbid")

    server_id: UUID
    deletion_event_id: UUID
    access_version: int = Field(gt=0)
    status: Literal["pending", "completed"]
    requested_at: AwareDatetime
    completed_at: AwareDatetime | None
