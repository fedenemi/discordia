"""HTTP schemas for user profiles."""

from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

from app.modules.profile.service import MAX_PROFILE_NAME_IDS


class ProfileNamesRequest(BaseModel):
    """Bound explicit identity lookups; do not accept search or profile fields."""

    model_config = ConfigDict(extra="forbid")
    user_ids: list[UUID] = Field(min_length=1, max_length=MAX_PROFILE_NAME_IDS)


class ProfileNameResponse(BaseModel):
    """The only profile fields exposed to other authenticated accounts."""

    user_id: UUID
    name: str
    avatar: str | None
    custom_status: str


class ProfileResponse(BaseModel):
    """Represent the authenticated user's profile."""

    name: str
    avatar: str | None
    custom_status: str
    description: str
    registered_at: datetime
    activity_preference: str
