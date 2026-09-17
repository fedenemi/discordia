"""HTTP schemas for user profiles."""

from datetime import datetime

from pydantic import BaseModel


class ProfileResponse(BaseModel):
    """Represent the authenticated user's profile."""

    name: str
    avatar: str | None
    description: str
    registered_at: datetime
