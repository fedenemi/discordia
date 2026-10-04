"""Read minimal administrative account pages from Users-owned PostgreSQL.

The caller owns the operation-scoped session and must authorize before these
queries. Account/profile rows share one owner, so a single join provides names
without remote calls, N+1 lookups, or loading credentials into application memory.
"""

from uuid import UUID

from sqlalchemy import func, or_, select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.identity.administration.schemas import AccountStatus, AdminUserSummary
from app.modules.identity.administration.service import UserListPosition
from app.modules.identity.models import Profile, User


class SqlAlchemyAdministrativeUserRepository:
    """Use existing creation, status and prefix indexes for live bounded reads.

    Cursor resolution and page selection are separate statement snapshots. Neither
    locks accounts nor promises stability against subsequent renames or suspension.
    No passwords, sessions, security versions, or audit rows are selected.
    """

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def find_cursor(
        self, cursor: UUID, q: str, status: AccountStatus | None
    ) -> UserListPosition | None:
        """Resolve only an existing anchor that still matches both current filters."""
        statement = select(User.id, User.created_at).join(Profile, Profile.user_id == User.id)
        statement = _filter_accounts(statement.where(User.id == cursor), q, status)
        row = (await self._session.execute(statement)).one_or_none()
        return UserListPosition(id=row.id, created_at=row.created_at) if row else None

    async def list_users(
        self, limit: int, q: str, status: AccountStatus | None, position: UserListPosition | None
    ) -> list[AdminUserSummary]:
        """Read a minimal projection and one lookahead in descending creation order.

        UUID breaks creation-time ties. The lookahead avoids unbounded counts, and
        selecting explicit columns prevents accidental disclosure of identity secrets.
        """
        statement = select(
            User.id, User.email, Profile.display_name.label("name"), User.status, User.created_at
        ).join(Profile, Profile.user_id == User.id)
        statement = _filter_accounts(statement, q, status)
        if position is not None:
            statement = statement.where(
                tuple_(User.created_at, User.id) < tuple_(position.created_at, position.id)
            )
        statement = statement.order_by(User.created_at.desc(), User.id.desc()).limit(limit + 1)
        rows = (await self._session.execute(statement)).mappings().all()
        return [AdminUserSummary.model_validate(row) for row in rows]


def _filter_accounts(statement, q: str, status: AccountStatus | None):
    """Combine literal email/name prefixes with account state using owned indexes.

    PostgreSQL lowercases the pattern and display name under the same collation,
    avoiding Python Unicode casing differences. Email is already normalized in the
    schema, so its indexed column stays bare. Escape user wildcard characters first;
    only the appended '%' broadens matching.
    """
    if q:
        pattern = q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
        statement = statement.where(
            or_(
                User.email.like(func.lower(pattern), escape="\\"),
                func.lower(Profile.display_name).like(func.lower(pattern), escape="\\"),
            )
        )
    if status is not None:
        statement = statement.where(User.status == status)
    return statement
