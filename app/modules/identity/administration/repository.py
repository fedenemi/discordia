"""Read administrative account pages and persist serialized reactivation.

The caller owns the operation-scoped session and must authorize before these
queries. Account/profile rows share one owner, so a single join provides names
without remote calls, N+1 lookups, or loading credentials into application memory.
Reactivation uses a separate adapter and an account-first transaction so reads
never acquire mutation locks and writes cannot partially restore account access.
The staff-grant adapter follows the same locking order for the operator command.
"""

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import date, datetime
from uuid import UUID

from sqlalchemy import func, or_, select, tuple_, update
from sqlalchemy.ext.asyncio import AsyncSession, AsyncSessionTransaction
from sqlalchemy.orm import aliased

from app.modules.identity.administration.schemas import (
    AccountStatus,
    AdminAccountAction,
    AdminUserSummary,
)
from app.modules.identity.administration.service import (
    LockedAdministrativeAccount,
    LockedStaffCandidate,
    UserListPosition,
)
from app.modules.identity.metrics.models import ActivityCoverage, UserActivityDay
from app.modules.identity.models import AccountAction, Profile, User
from app.modules.identity.models import Session as LoginSession
from app.modules.identity.sessions.revocation import new_session_revocation_event
from app.modules.live.events import staff_accounts_changed

logger = logging.getLogger(__name__)


def _log_account_action(
    action: str, user_id: UUID, actor_user_id: UUID, security_version: int
) -> None:
    """Log a staff account transition where its audit row is staged.

    Suspension and reactivation are logged here instead of in the service because
    this point is reached only for a real transition: a repeated request for an
    account already in the target state stages no audit row and logs nothing. The
    line is written inside the transaction, so the commit that follows makes it
    true; a failed commit is reported by the error that aborts the request.
    """
    logger.info(
        "Account %s by staff",
        action,
        extra={
            "action": action,
            "user_id": user_id,
            "actor_user_id": actor_user_id,
            "security_version": security_version,
        },
    )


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


class SqlAlchemyUserInvestigationRepository:
    """Read one account's dossier facts through owned indexes, without locking.

    The account projection matches the directory summary. Activity uses the
    ``(day, user_id)`` primary key restricted to the caller's window, and actions use
    ``ix_account_actions_user_created_at_id``. Security versions, reasons, sessions
    and credentials are never selected.
    """

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def find_account(self, user_id: UUID) -> AdminUserSummary | None:
        statement = (
            select(
                User.id,
                User.email,
                Profile.display_name.label("name"),
                User.status,
                User.created_at,
            )
            .join(Profile, Profile.user_id == User.id)
            .where(User.id == user_id)
        )
        row = (await self._session.execute(statement)).mappings().one_or_none()
        return AdminUserSummary.model_validate(row) if row else None

    async def list_active_days(self, user_id: UUID, start: date, end: date) -> list[date]:
        """Return distinct activity days in the inclusive window, newest first."""
        statement = (
            select(UserActivityDay.day)
            .where(
                UserActivityDay.user_id == user_id,
                UserActivityDay.day >= start,
                UserActivityDay.day <= end,
            )
            .order_by(UserActivityDay.day.desc())
        )
        return list((await self._session.execute(statement)).scalars())

    async def activity_tracking_started_at(self) -> datetime | None:
        """Read the singleton rollout boundary that separates unknown from inactive."""
        statement = select(ActivityCoverage.started_at).where(ActivityCoverage.id == 1)
        return (await self._session.execute(statement)).scalar_one_or_none()

    async def list_account_actions(self, user_id: UUID, limit: int) -> list[AdminAccountAction]:
        """Read newest actions first with the actor's current display name, if any."""
        actor = aliased(Profile)
        statement = (
            select(
                AccountAction.id,
                AccountAction.action,
                AccountAction.origin,
                AccountAction.actor_user_id,
                actor.display_name.label("actor_name"),
                AccountAction.created_at,
            )
            .outerjoin(actor, actor.user_id == AccountAction.actor_user_id)
            .where(AccountAction.user_id == user_id)
            .order_by(AccountAction.created_at.desc(), AccountAction.id.desc())
            .limit(limit)
        )
        rows = (await self._session.execute(statement)).mappings().all()
        return [AdminAccountAction.model_validate(row) for row in rows]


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


class SqlAlchemyAccountReactivationRepository:
    """Commit reactivation, session invalidation and audit in one scoped transaction.

    A fresh request session locks the account before touching sessions, matching
    other identity mutations. The application chooses whether a transition is
    necessary. Failed writes leave the suspended account unchanged.
    """

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    def transaction(self) -> AsyncSessionTransaction:
        """Commit successful orchestration and roll back any failure."""
        return self._session.begin()

    async def lock_account(self, user_id: UUID) -> LockedAdministrativeAccount | None:
        """Hold the account lock until commit without loading credential fields."""
        row = (
            await self._session.execute(
                select(User.status, User.security_version)
                .where(User.id == user_id)
                .with_for_update()
            )
        ).one_or_none()
        return LockedAdministrativeAccount(row.status, row.security_version) if row else None

    async def activate_account(self, user_id: UUID, changed_at: datetime) -> None:
        """Advance the version on the locked account without resetting history."""
        await self._session.execute(
            update(User)
            .where(User.id == user_id)
            .values(
                status="active", security_version=User.security_version + 1, updated_at=changed_at
            )
        )

    async def revoke_sessions(self, user_id: UUID, revoked_at: datetime) -> list[UUID]:
        """Invalidate residual suspension sessions while preserving earlier reasons.

        The existing suspension reason describes why old credentials cannot return.
        RETURNING selects changed rows so repeats cannot duplicate outbox events.
        """
        return list(
            (
                await self._session.execute(
                    update(LoginSession)
                    .where(LoginSession.user_id == user_id, LoginSession.revoked_at.is_(None))
                    .values(revoked_at=revoked_at, revocation_reason="suspension")
                    .returning(LoginSession.id)
                )
            ).scalars()
        )

    def record_reactivation(
        self, user_id: UUID, actor_id: UUID, security_version: int, changed_at: datetime
    ) -> None:
        """Stage the staff-attributed transition at its unique new account version."""
        self._session.add(
            AccountAction(
                user_id=user_id,
                actor_user_id=actor_id,
                origin="staff",
                action="reactivated",
                security_version=security_version,
                created_at=changed_at,
            )
        )
        self._session.add(staff_accounts_changed(actor_id, user_id))
        _log_account_action("reactivated", user_id, actor_id, security_version)

    def add_revocation_event(self, user_id: UUID, session_id: UUID, revoked_at: datetime) -> None:
        """Reuse the existing outbox contract for each newly revoked session."""
        self._session.add(
            new_session_revocation_event(
                user_id=user_id, session_id=session_id, revoked_at=revoked_at
            )
        )


class SqlAlchemyAccountSuspensionTransaction:
    """Execute the persistence steps selected by one staff suspension service call.

    The account lock precedes session changes, matching login, refresh, and reset.
    State and outbox rows remain inside the request transaction; later RabbitMQ
    delivery is at-least-once and does not guarantee an immediate socket close.
    """

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def lock_account(self, user_id: UUID) -> LockedAdministrativeAccount | None:
        row = (
            await self._session.execute(
                select(User.status, User.security_version)
                .where(User.id == user_id)
                .with_for_update()
            )
        ).one_or_none()
        return LockedAdministrativeAccount(row.status, row.security_version) if row else None

    async def mark_suspended(
        self, user_id: UUID, security_version: int, updated_at: datetime
    ) -> None:
        await self._session.execute(
            update(User)
            .where(User.id == user_id)
            .values(status="suspended", security_version=security_version, updated_at=updated_at)
        )

    async def revoke_unrevoked_sessions(
        self, *, user_id: UUID, revoked_at: datetime, reason: str
    ) -> list[UUID]:
        return list(
            (
                await self._session.execute(
                    update(LoginSession)
                    .where(LoginSession.user_id == user_id, LoginSession.revoked_at.is_(None))
                    .values(revoked_at=revoked_at, revocation_reason=reason)
                    .returning(LoginSession.id)
                )
            ).scalars()
        )

    def add_account_action(
        self,
        *,
        user_id: UUID,
        actor_user_id: UUID,
        security_version: int,
        created_at: datetime,
    ) -> None:
        self._session.add(
            AccountAction(
                user_id=user_id,
                actor_user_id=actor_user_id,
                origin="staff",
                action="suspended",
                security_version=security_version,
                reason=None,
                created_at=created_at,
            )
        )
        self._session.add(staff_accounts_changed(actor_user_id, user_id))
        _log_account_action("suspended", user_id, actor_user_id, security_version)

    def add_session_revocation_event(
        self, *, user_id: UUID, session_id: UUID, revoked_at: datetime
    ) -> None:
        self._session.add(
            new_session_revocation_event(
                user_id=user_id, session_id=session_id, revoked_at=revoked_at
            )
        )


class SqlAlchemyAccountSuspensionRepository:
    """Provide an isolated transaction for each account-suspension command."""

    def __init__(self, session_factory) -> None:
        self._session_factory = session_factory

    @asynccontextmanager
    async def transaction(self) -> AsyncIterator[SqlAlchemyAccountSuspensionTransaction]:
        async with self._session_factory() as session, session.begin():
            yield SqlAlchemyAccountSuspensionTransaction(session)


class SqlAlchemyStaffGrantRepository:
    """Persist one operator staff grant inside a single caller-owned session.

    The ``grant_staff`` command opens the session with the operator database
    identity; nothing in the running API constructs this adapter. Like the other
    account transitions it locks the account row first, so a concurrent login or
    refresh either commits before the grant and is revoked by it, or waits and then
    observes the new security version. Only rows the statements actually changed
    are reported back, which keeps a repeated command from duplicating events.
    """

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    def transaction(self) -> AsyncSessionTransaction:
        """Commit the complete grant or roll every staged write back."""
        return self._session.begin()

    async def lock_account_by_email(self, email: str) -> LockedStaffCandidate | None:
        """Resolve the unique normalized email and hold its account lock until commit."""
        row = (
            await self._session.execute(
                select(User.id, User.status, User.security_version, User.is_staff)
                .where(User.email == email)
                .with_for_update()
            )
        ).one_or_none()
        if row is None:
            return None
        return LockedStaffCandidate(row.id, row.status, row.security_version, row.is_staff)

    async def mark_staff(self, user_id: UUID, security_version: int, changed_at: datetime) -> None:
        """Set the flag and the new version together on the locked account."""
        await self._session.execute(
            update(User)
            .where(User.id == user_id)
            .values(is_staff=True, security_version=security_version, updated_at=changed_at)
        )

    async def revoke_sessions(self, user_id: UUID, revoked_at: datetime) -> list[UUID]:
        """Revoke still-open sessions with the schema's ``staff_change`` reason.

        Earlier revocations keep their own time and reason. RETURNING selects only
        the sessions changed here, one outbox event each.
        """
        return list(
            (
                await self._session.execute(
                    update(LoginSession)
                    .where(LoginSession.user_id == user_id, LoginSession.revoked_at.is_(None))
                    .values(revoked_at=revoked_at, revocation_reason="staff_change")
                    .returning(LoginSession.id)
                )
            ).scalars()
        )

    def record_staff_grant(
        self, user_id: UUID, security_version: int, changed_at: datetime
    ) -> None:
        """Stage the actor-less ``bootstrap`` audit action at the new account version."""
        self._session.add(
            AccountAction(
                user_id=user_id,
                actor_user_id=None,
                origin="bootstrap",
                action="staff_granted",
                security_version=security_version,
                created_at=changed_at,
            )
        )

    def add_revocation_event(self, user_id: UUID, session_id: UUID, revoked_at: datetime) -> None:
        """Reuse the existing outbox contract for each newly revoked session."""
        self._session.add(
            new_session_revocation_event(
                user_id=user_id, session_id=session_id, revoked_at=revoked_at
            )
        )
