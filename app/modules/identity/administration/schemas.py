"""Define bounded administrative account discovery without credential fields."""

from datetime import date
from typing import Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator

AccountStatus = Literal["active", "suspended"]
AccountActionType = Literal["suspended", "reactivated", "staff_granted", "staff_revoked"]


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


class AdminAccountAction(BaseModel):
    """Expose one retained platform-level transition, never its security version.

    ``actor_name`` is the actor's current display name, not a historical snapshot.
    Bootstrap actions have no actor.
    """

    id: UUID
    action: AccountActionType
    origin: Literal["staff", "bootstrap"]
    actor_user_id: UUID | None
    actor_name: str | None
    created_at: AwareDatetime


class AdminUserActivity(BaseModel):
    """Describe validated activity days inside one fixed, inclusive UTC window.

    ``tracking_started_at`` lets clients distinguish "no activity" from days that
    precede activity tracking; history before that boundary is unknown, not zero.
    """

    start_date: date
    end_date: date
    active_days: list[date]
    tracking_started_at: AwareDatetime | None


class AdminUserInvestigation(BaseModel):
    """Combine the Users-owned facts of a staff investigation dossier."""

    account: AdminUserSummary
    activity: AdminUserActivity
    account_actions: list[AdminAccountAction]
    more_account_actions: bool
