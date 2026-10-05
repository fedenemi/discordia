"""Define bounded administrative account discovery without credential fields."""

from typing import Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator

AccountStatus = Literal["active", "suspended"]


class AdminUserListQuery(BaseModel):
    """Bound input and treat an empty prefix as an unfiltered account search."""

    model_config = ConfigDict(extra="forbid")

    q: str = Field(default="", max_length=254, description="Literal email or name prefix.")
    status: AccountStatus | None = None
    limit: int = Field(default=50, ge=1, le=100)
    cursor: UUID | None = None

    @field_validator("q")
    @classmethod
    def normalize_prefix(cls, value: str) -> str:
        """Trim external whitespace and reject bytes PostgreSQL cannot store in text."""
        if "\x00" in value:
            raise ValueError("Search must not contain null characters")
        return value.strip()


class AdminUserSummary(BaseModel):
    id: UUID
    email: str
    name: str
    status: AccountStatus
    created_at: AwareDatetime


class AdminUserListResponse(BaseModel):
    users: list[AdminUserSummary]
    next_cursor: UUID | None
