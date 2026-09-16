"""Application workflow for retrieving the authenticated user's profile."""

from uuid import UUID

from app.modules.profile.repository import ProfileRecord, ProfileRepository


class ProfileNotFoundError(Exception):
    """Raised when the requested user's profile does not exist."""


class ProfileService:
    """Coordinate profile retrieval."""

    def __init__(self, repository: ProfileRepository) -> None:
        """Store the profile repository dependency."""
        self._repository = repository

    async def get_my_profile(self, user_id: UUID) -> ProfileRecord:
        """Return the profile belonging to the authenticated user."""
        profile = await self._repository.find_by_user_id(user_id)

        if profile is None:
            raise ProfileNotFoundError

        return profile
