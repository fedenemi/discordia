"""Application workflow for reading and editing the authenticated user's profile."""

from uuid import UUID

from app.integrations.object_storage.ports import AvatarStorage
from app.modules.profile.repository import ProfileRecord, ProfileRepository

MAX_NAME_LENGTH = 100
MAX_DESCRIPTION_LENGTH = 500


class ProfileNotFoundError(Exception):
    """Raised when the requested user's profile does not exist."""


class ProfileValidationError(Exception):
    """Raised when submitted profile data does not satisfy business rules."""


class ProfileService:
    """Coordinate profile retrieval and editing."""

    def __init__(self, repository: ProfileRepository, avatar_storage: AvatarStorage) -> None:
        """Store the profile repository and avatar storage dependencies."""
        self._repository = repository
        self._avatar_storage = avatar_storage

    async def get_my_profile(self, user_id: UUID) -> ProfileRecord:
        """Return the profile belonging to the authenticated user."""
        profile = await self._repository.find_by_user_id(user_id)

        if profile is None:
            raise ProfileNotFoundError

        return profile

    async def edit_my_profile(
        self,
        user_id: UUID,
        *,
        name: str | None,
        description: str | None,
        avatar_bytes: bytes | None,
    ) -> ProfileRecord:
        """Validate and apply only the fields the caller supplied.

        ``avatar_bytes`` is expected to already be format/size-validated by the
        caller (the transport layer knows the declared content type; this
        service only knows bytes), so validation of it belongs one layer up.
        """
        normalized_name = self._normalize_name(name) if name is not None else None
        normalized_description = (
            self._normalize_description(description) if description is not None else None
        )

        avatar_url: str | None = None
        if avatar_bytes is not None:
            uploaded = await self._avatar_storage.upload(avatar_bytes, user_id)
            avatar_url = uploaded.url

        profile = await self._repository.update(
            user_id,
            display_name=normalized_name,
            bio=normalized_description,
            avatar_url=avatar_url,
        )

        if profile is None:
            raise ProfileNotFoundError

        return profile

    @staticmethod
    def _normalize_name(name: str) -> str:
        trimmed = name.strip()
        if not trimmed:
            raise ProfileValidationError("El nombre no puede estar vacío.")
        if len(trimmed) > MAX_NAME_LENGTH:
            raise ProfileValidationError(
                f"El nombre no puede superar {MAX_NAME_LENGTH} caracteres."
            )
        return trimmed

    @staticmethod
    def _normalize_description(description: str) -> str:
        if len(description) > MAX_DESCRIPTION_LENGTH:
            raise ProfileValidationError(
                f"La descripción no puede superar {MAX_DESCRIPTION_LENGTH} caracteres."
            )
        return description
