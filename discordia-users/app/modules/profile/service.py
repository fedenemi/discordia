"""Coordinate distinct public-profile admission and existing own-profile editing.

Public reads expose only the approved detached fields for an active account;
unknown/suspended targets remain indistinguishable. Own-profile writes keep
validation and media boundaries independent of this read-only operation.
"""

from uuid import UUID

from app.integrations.object_storage.ports import AvatarStorage
from app.modules.profile.contracts import (
    ProfileRecord,
    ProfileRepository,
    ProfileSummary,
    PublicProfileRecord,
)

MAX_NAME_LENGTH = 100
MAX_DESCRIPTION_LENGTH = 500
MAX_CUSTOM_STATUS_LENGTH = 64
MAX_PROFILE_NAME_IDS = 50


class ProfileNotFoundError(Exception):
    """The requested profile is absent or unavailable; do not reveal account state."""


class ProfileValidationError(Exception):
    """Raised when submitted profile data does not satisfy business rules."""


class ProfileService:
    """Coordinate profile retrieval and editing."""

    def __init__(self, repository: ProfileRepository, avatar_storage: AvatarStorage) -> None:
        """Store the profile repository and avatar storage dependencies."""
        self._repository = repository
        self._avatar_storage = avatar_storage

    async def get_profile_names(self, user_ids: list[UUID]) -> dict[UUID, ProfileSummary]:
        """Resolve names, custom status and avatars visible to any Gateway-authenticated account.

        This is identity lookup, not channel access: Servers/Communications own
        presence visibility. Bound the submitted count before deduplication so
        repeated IDs cannot bypass the request limit. Preserve first-requested
        order and omit absent profiles. Status text and avatar references share name visibility,
        including without shared membership; private profile fields stay excluded.
        Reads reflect one committed snapshot, not a promise of future freshness.
        """
        if not 1 <= len(user_ids) <= MAX_PROFILE_NAME_IDS:
            raise ProfileValidationError("Request between 1 and 50 user IDs.")
        unique_ids = list(dict.fromkeys(user_ids))
        names = await self._repository.find_names(unique_ids)
        return {user_id: names[user_id] for user_id in unique_ids if user_id in names}

    async def get_activity_preferences(self, user_ids: list[UUID]) -> list[tuple[UUID, str, int]]:
        """Return a bounded snapshot for trusted presence reconciliation."""
        return await self._repository.find_activity_preferences(list(dict.fromkeys(user_ids)))

    async def get_my_profile(self, user_id: UUID) -> ProfileRecord:
        """Return the profile belonging to the authenticated user."""
        profile = await self._repository.find_by_user_id(user_id)

        if profile is None:
            raise ProfileNotFoundError

        return profile

    async def get_public_profile(self, user_id: UUID) -> PublicProfileRecord:
        """Expose the approved public fields only for a currently active account.

        Absent and suspended targets share one outcome. This is a committed read
        snapshot, not a future availability grant; no upload or own-profile read
        is needed and private preference/registration fields never enter the result.
        """
        candidate = await self._repository.find_public_profile(user_id)
        if candidate is None or candidate.account_status != "active":
            raise ProfileNotFoundError
        return PublicProfileRecord(
            candidate.user_id, candidate.name, candidate.avatar, candidate.description
        )

    async def edit_my_profile(
        self,
        user_id: UUID,
        *,
        name: str | None,
        description: str | None,
        avatar_bytes: bytes | None,
        custom_status: str | None = None,
        activity_preference: str | None = None,
    ) -> ProfileRecord:
        """Validate and apply only the fields the caller supplied.

        Transport validates image bytes before this operation. Validate text and
        existence before uploading; the repository then commits all supplied
        fields together under its profile-row lock. Immutable upload IDs prevent
        a failed commit or concurrent upload from changing the previous avatar.
        A failed commit can leave an unreferenced provider asset, never a changed
        existing asset; provider cleanup is not part of this transaction.
        """
        normalized_name, normalized_description, normalized_status = self._validate_edit(
            name, description, custom_status, activity_preference
        )

        # Do not spend provider resources for a missing local profile. The update
        # still rechecks existence because deletion may race with the upload.
        if await self._repository.find_by_user_id(user_id) is None:
            raise ProfileNotFoundError
        if all(
            value is None
            for value in (name, description, avatar_bytes, custom_status, activity_preference)
        ):
            return await self.get_my_profile(user_id)

        avatar_url: str | None = None
        if avatar_bytes is not None:
            uploaded = await self._avatar_storage.upload(avatar_bytes, user_id)
            avatar_url = uploaded.url

        profile = await self._repository.update(
            user_id,
            display_name=normalized_name,
            bio=normalized_description,
            avatar_url=avatar_url,
            **({"custom_status": normalized_status} if custom_status is not None else {}),
            **(
                {"activity_preference": activity_preference}
                if activity_preference is not None
                else {}
            ),
        )

        if profile is None:
            raise ProfileNotFoundError

        return profile

    @classmethod
    def _validate_edit(cls, name, description, custom_status, activity_preference):
        """Reject invalid text before any avatar upload or database mutation."""
        if activity_preference is not None and activity_preference not in {
            "automatic",
            "do_not_disturb",
            "invisible",
        }:
            raise ProfileValidationError("Invalid activity preference.")
        return (
            cls._normalize_name(name) if name is not None else None,
            cls._normalize_description(description) if description is not None else None,
            cls._normalize_status(custom_status),
        )

    @staticmethod
    def _normalize_name(name: str) -> str:
        trimmed = name.strip()
        if not trimmed:
            raise ProfileValidationError("Name cannot be empty.")
        if "\x00" in trimmed:
            raise ProfileValidationError("Name cannot contain null characters.")
        if len(trimmed) > MAX_NAME_LENGTH:
            raise ProfileValidationError(f"Name cannot exceed {MAX_NAME_LENGTH} characters.")
        return trimmed

    @staticmethod
    def _normalize_description(description: str) -> str:
        if "\x00" in description:
            raise ProfileValidationError("Description cannot contain null characters.")
        if len(description) > MAX_DESCRIPTION_LENGTH:
            raise ProfileValidationError(
                f"Description cannot exceed {MAX_DESCRIPTION_LENGTH} characters."
            )
        return description

    @staticmethod
    def _normalize_status(value: str | None) -> str | None:
        """Empty text clears status; omission preserves it under the row lock.

        Count Unicode code points, matching PostgreSQL VARCHAR and both clients.
        Validate before any avatar upload so rejected edits have no side effects.
        """
        if value is None:
            return None
        value = value.strip()
        if "\x00" in value or len(value) > MAX_CUSTOM_STATUS_LENGTH:
            raise ProfileValidationError(
                "Custom status must contain at most 64 characters and no NUL."
            )
        return value
