"""Detached profile data and the persistence boundary used by application policy.

The application coordinates uploads and partial updates without depending on a
SQLAlchemy session. Persistence owns locking and atomic writes of supplied fields.
"""

from dataclasses import dataclass
from datetime import datetime
from typing import Protocol
from uuid import UUID


@dataclass(frozen=True)
class ProfileSummary:
    """Public-to-authenticated-accounts identity without private profile fields."""

    user_id: UUID
    name: str
    avatar: str | None
    custom_status: str = ""


class ProfileReadUnavailableError(RuntimeError):
    """A public projection could not establish its current snapshot."""


@dataclass(frozen=True)
class PublicProfileCandidate:
    """Keep availability internal; this candidate is never a transport response."""

    user_id: UUID
    name: str
    avatar: str | None
    description: str
    account_status: str


@dataclass(frozen=True)
class PublicProfileRecord:
    """The authenticated public read excludes account/security and own-only data."""

    user_id: UUID
    name: str
    avatar: str | None
    description: str


@dataclass(frozen=True)
class ProfileRecord:
    """A profile snapshot safe to return after its database session closes."""

    user_id: UUID
    name: str
    avatar: str | None
    description: str
    registered_at: datetime
    custom_status: str = ""
    activity_preference: str = "automatic"
    activity_preference_version: int = 1


class ProfileRepository(Protocol):
    """Read owned profiles and atomically apply only supplied fields."""

    async def find_by_user_id(self, user_id: UUID) -> ProfileRecord | None: ...

    async def find_activity_preferences(
        self, user_ids: list[UUID]
    ) -> list[tuple[UUID, str, int]]: ...

    async def find_public_profile(self, user_id: UUID) -> PublicProfileCandidate | None:
        """Read minimal data plus availability, or raise ProfileReadUnavailableError."""
        ...

    async def find_names(self, user_ids: list[UUID]) -> dict[UUID, ProfileSummary]:
        """Read bounded ID/name/avatar summaries, omitting absent profiles."""
        ...

    async def update(
        self,
        user_id: UUID,
        *,
        display_name: str | None,
        bio: str | None,
        avatar_url: str | None,
        custom_status: str | None = None,
        activity_preference: str | None = None,
    ) -> ProfileRecord | None:
        """Commit a partial update and return its snapshot, or None if missing."""
        ...
