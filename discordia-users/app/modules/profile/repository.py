"""Persisted profile queries."""

from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError

from app.db.session import SessionFactory
from app.modules.identity.models import IdentityOutbox, Profile, User
from app.modules.live.events import profile_updated
from app.modules.profile.contracts import (
    ProfileReadUnavailableError,
    ProfileSummary,
    PublicProfileCandidate,
)
from app.modules.profile.contracts import ProfileRecord as ProfileRecord


class ProfileRepository:
    """Load and update profile information in the Users database."""

    def __init__(self, session_factory: SessionFactory) -> None:
        """Keep the session factory without owning its lifecycle."""
        self._session_factory = session_factory

    async def find_names(self, user_ids: list[UUID]) -> dict[UUID, ProfileSummary]:
        """Read current identity summaries without loading private account fields.

        The service bounds and deduplicates IDs before this operation. PostgreSQL
        supplies one statement snapshot; closing the operation-scoped session
        leaves detached summaries, with no promise of freshness after the read.
        Missing profiles are omitted, and no channel authorization is inferred.
        """
        statement = select(
            Profile.user_id, Profile.display_name, Profile.avatar_url, Profile.custom_status
        ).where(Profile.user_id.in_(user_ids))
        async with self._session_factory() as session:
            rows = (await session.execute(statement)).all()
        return {
            row.user_id: ProfileSummary(
                row.user_id, row.display_name, row.avatar_url, row.custom_status
            )
            for row in rows
        }

    async def find_by_user_id(self, user_id: UUID) -> ProfileRecord | None:
        """Return the profile and registration date for one user."""
        statement = (
            select(
                Profile.user_id,
                Profile.display_name,
                Profile.avatar_url,
                Profile.bio,
                Profile.custom_status,
                Profile.activity_preference,
                Profile.activity_preference_version,
                User.created_at,
            )
            .join(User, User.id == Profile.user_id)
            .where(User.id == user_id)
        )

        async with self._session_factory() as session:
            row = (await session.execute(statement)).one_or_none()

        if row is None:
            return None

        return ProfileRecord(
            user_id=row.user_id,
            name=row.display_name,
            avatar=row.avatar_url,
            description=row.bio,
            custom_status=row.custom_status,
            registered_at=row.created_at,
            activity_preference=row.activity_preference,
            activity_preference_version=row.activity_preference_version,
        )

    async def find_activity_preferences(self, user_ids: list[UUID]) -> list[tuple[UUID, str, int]]:
        """Read the bounded batch in one snapshot without other profile data."""
        statement = select(
            Profile.user_id, Profile.activity_preference, Profile.activity_preference_version
        ).where(Profile.user_id.in_(user_ids))
        async with self._session_factory() as session:
            rows = (await session.execute(statement)).all()
        return [
            (row.user_id, row.activity_preference, row.activity_preference_version) for row in rows
        ]

    async def find_public_profile(self, user_id: UUID) -> PublicProfileCandidate | None:
        """Read one account/profile snapshot without loading private account columns.

        The application decides active-only visibility. No connection survives the
        detached candidate, and a database failure never masquerades as absence.
        """
        statement = (
            select(
                Profile.user_id,
                Profile.display_name,
                Profile.avatar_url,
                Profile.bio,
                User.status.label("account_status"),
            )
            .join(User, User.id == Profile.user_id)
            .where(Profile.user_id == user_id)
        )
        try:
            async with self._session_factory() as session:
                row = (await session.execute(statement)).one_or_none()
        except SQLAlchemyError as error:
            raise ProfileReadUnavailableError() from error
        return (
            None
            if row is None
            else PublicProfileCandidate(
                row.user_id, row.display_name, row.avatar_url, row.bio, row.account_status
            )
        )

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
        """Serialize partial writes and return this transaction's committed snapshot.

        The row lock prevents disjoint edits from losing each other's fields. The
        version counts actual writes; it is not an optimistic compare-and-swap.
        Build the response under the same lock, then return only after commit, so
        another writer cannot replace this request's result during a second read.
        """

        async with self._session_factory() as session, session.begin():
            profile = await session.get(Profile, user_id, with_for_update=True)

            if profile is None:
                return None

            if display_name is not None:
                profile.display_name = display_name
            if bio is not None:
                profile.bio = bio
            if avatar_url is not None:
                profile.avatar_url = avatar_url
            if custom_status is not None:
                profile.custom_status = custom_status
            if (
                activity_preference is not None
                and activity_preference != profile.activity_preference
            ):
                profile.activity_preference = activity_preference
                profile.activity_preference_version += 1
                session.add(_preference_event(profile))
            profile.version += 1
            if any(value is not None for value in (display_name, bio, avatar_url, custom_status)):
                # Other people see these fields; the activity preference has its own event.
                session.add(profile_updated(user_id))
            registered_at = await session.scalar(select(User.created_at).where(User.id == user_id))
            result = ProfileRecord(
                user_id=user_id,
                name=profile.display_name,
                custom_status=profile.custom_status,
                avatar=profile.avatar_url,
                description=profile.bio,
                registered_at=registered_at,
                activity_preference=profile.activity_preference,
                activity_preference_version=profile.activity_preference_version,
            )

        return result


def _preference_event(profile: Profile) -> IdentityOutbox:
    """Build the event while the transaction retains the authoritative row lock.

    The stable ID and revision describe the committed transition. The caller must
    add this row to the same transaction as the profile mutation so rollback cannot
    leave either change without the other.
    """
    return IdentityOutbox(
        id=uuid4(),
        user_id=profile.user_id,
        event_type="users.activity_preference_changed.v1",
        payload={
            "user_id": str(profile.user_id),
            "activity_preference": profile.activity_preference,
            "activity_preference_version": str(profile.activity_preference_version),
        },
    )
