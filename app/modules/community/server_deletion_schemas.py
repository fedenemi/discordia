"""Define the administrative server deletion HTTP contract."""

from typing import Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator, model_validator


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


class OwnerServerDeletionResponse(BaseModel):
    """Expose retained progress without rounding the database bigint in clients.

    Owner commands and recovery reads share this projection. Staff DELETE and
    event payloads retain their existing numeric revision. No requester, retained
    name or individual receipt timestamp is disclosed through this representation.
    Completion means both owning services acknowledged, not broker publication.
    """

    model_config = ConfigDict(extra="forbid")

    server_id: UUID
    deletion_event_id: UUID
    access_version: str = Field(strict=True, pattern=r"^[1-9][0-9]{0,18}$")
    status: Literal["pending", "completed"]
    requested_at: AwareDatetime
    completed_at: AwareDatetime | None

    @field_validator("access_version")
    @classmethod
    def bound_revision(cls, value: str) -> str:
        """Accept only a positive canonical decimal within PostgreSQL bigint."""
        if int(value) > 9223372036854775807:
            raise ValueError("Access version exceeds bigint")
        return value

    @model_validator(mode="after")
    def check_completion(self) -> "OwnerServerDeletionResponse":
        """Prevent a result from claiming completion without coherent retained time."""
        if (self.status == "completed") != (self.completed_at is not None):
            raise ValueError("Completion status and timestamp must agree")
        if self.completed_at is not None and self.completed_at < self.requested_at:
            raise ValueError("Completion cannot precede the request")
        return self
