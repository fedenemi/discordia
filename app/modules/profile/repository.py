"""Persisted profile queries."""

from dataclasses import dataclass
from datetime import datetime
from uuid import UUID

from sqlalchemy import select

from app.db.session import SessionFactory
from app.modules.identity.models import Profile, User


@dataclass(frozen=True)
class ProfileRecord:
    """Detached profile data returned by the repository."""

    user_id: UUID
    name: str
    avatar: str | None
    description: str
    registered_at: datetime


class ProfileRepository:
    """Load profile information from the Users database."""

    def __init__(self, session_factory: SessionFactory) -> None:
        """Keep the session factory without owning its lifecycle."""
        self._session_factory = session_factory

    async def find_by_user_id(self, user_id: UUID) -> ProfileRecord | None:
        """Return the profile and registration date for one user."""
        statement = (
            select(
                Profile.user_id,
                Profile.display_name,
                Profile.avatar_url,
                Profile.bio,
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
            registered_at=row.created_at,
        )
