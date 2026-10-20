"""Define the staged name-save surface of the canonical settings contract.

Revision strings use the existing lossless bigint validation. This stage accepts
only name/keep operations; media actions must fail as a whole until the atomic
media implementation is available, rather than silently saving half a request.
"""

from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator
from pydantic.json_schema import SkipJsonSchema

from app.modules.community.schemas import CreateServerRequest, MemberReadVersion


class ServerSettingsRequest(BaseModel):
    """Accept an observed revision and optional strictly validated name/keep fields."""

    model_config = ConfigDict(extra="forbid")
    settings_version: MemberReadVersion
    name: (
        Annotated[str, Field(strict=True, min_length=1, max_length=100)] | SkipJsonSchema[None]
    ) = None
    icon_action: Literal["keep"] = "keep"
    banner_action: Literal["keep"] = "keep"

    @field_validator("name", mode="before")
    @classmethod
    def require_present_name_string(cls, value: object) -> str:
        """Distinguish omission from null, which cannot remove a server name."""
        if not isinstance(value, str):
            raise ValueError("A supplied name must be a string")
        return value

    @field_validator("name")
    @classmethod
    def normalize_name(cls, value: str) -> str:
        """Reuse creation's exact rule after checking the original input length.

        Trimming before the field's length check would accept oversized inputs.
        Creation remains authoritative for whitespace, nulls and printability;
        settings must not adopt the different role-name normalization policy.
        """
        return CreateServerRequest.name_must_be_non_blank_after_strip(value)


class ServerSettingsResponse(BaseModel):
    """Expose the complete observed or committed representation, never authority."""

    server_id: UUID
    name: str
    icon_url: str | None
    banner_url: str | None
    settings_version: MemberReadVersion
