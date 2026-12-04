"""Implement identity and session database operations with SQLAlchemy.

The application workflow asks for candidates and transactions through protocols
defined in ``login.py``. This module supplies those operations and owns the
actual SQLAlchemy sessions. Candidate lookup uses a short-lived session that closes
before expensive password hashing begins; the attempt then uses a new transaction to
lock the user, recheck mutable security state, and either insert the login session
or 2FA challenge or store one more failed password attempt. Session validation,
refresh, and logout use the same module because they share account-first locking
and the same mutable session-state boundary.
"""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import SessionFactory
from app.modules.identity.metrics.models import UserActivityDay
from app.modules.identity.metrics.repository import record_signin_day
from app.modules.identity.models import Session as LoginSession
from app.modules.identity.models import TwoFactorChallenge, TwoFactorConfiguration, User
from app.modules.identity.sessions.lifecycle import CurrentSessionIdentity, SessionValidationClaims
from app.modules.identity.sessions.login import (
    AuthenticationCandidate,
    NewSession,
    NewTwoFactorChallenge,
)
from app.modules.identity.sessions.revocation import new_session_revocation_event


class SqlAlchemyLoginTransaction:
    """Expose only login operations that are valid inside an active transaction.

    The enclosing unit of work owns commit, rollback, and session closure. Restricting
    this adapter to locking and insertion prevents application code from controlling
    SQLAlchemy lifecycle directly.
    """

    def __init__(self, session: AsyncSession) -> None:
        """Retain the active session without taking ownership of its lifecycle."""
        self._session = session
        self.new_session: NewSession | None = None

    async def lock_authentication_candidate(self, user_id: UUID) -> AuthenticationCandidate | None:
        """Prevent account security changes until the login transaction finishes.

        The returned state is compared with the pre-Argon2 snapshot. A missing or
        changed account makes the application service abort before insertion.
        """
        statement = _candidate_query().where(User.id == user_id).with_for_update(of=User)
        row = (await self._session.execute(statement)).one_or_none()
        return _to_candidate(row)

    def add_session(self, new_session: NewSession) -> None:
        """Stage a session that commits atomically with the locked security recheck."""
        self.new_session = new_session
        self._session.add(
            LoginSession(
                id=new_session.session_id,
                user_id=new_session.user_id,
                refresh_token_hash=new_session.refresh_token_hash,
                created_at=new_session.created_at,
                expires_at=new_session.expires_at,
            )
        )

    def add_two_factor_challenge(self, challenge: NewTwoFactorChallenge) -> None:
        """Stage a digest-only first-factor proof without creating a session."""
        self._session.add(
            TwoFactorChallenge(
                id=challenge.challenge_id,
                user_id=challenge.user_id,
                challenge_hash=challenge.challenge_hash,
                authenticated_security_version=challenge.authenticated_security_version,
                refresh_token_delivery=challenge.refresh_token_delivery,
                created_at=challenge.created_at,
                expires_at=challenge.expires_at,
            )
        )

    async def record_failed_password_attempt(
        self,
        user_id: UUID,
        failed_attempts: int,
        locked_until: datetime | None,
    ) -> None:
        """Write the lockout state on the account row this transaction already locked.

        ``updated_at`` is left alone: it records changes to the account itself, and a
        stranger's wrong guess is not one.
        """
        await self._session.execute(
            update(User)
            .where(User.id == user_id)
            .values(password_failed_attempts=failed_attempts, password_locked_until=locked_until)
        )

    async def reset_failed_password_attempts(self, user_id: UUID) -> None:
        """Clear the count and lock in the same commit as the session or challenge."""
        await self._session.execute(
            update(User)
            .where(User.id == user_id)
            .values(password_failed_attempts=0, password_locked_until=None)
        )


class SqlAlchemyLoginUnitOfWork:
    """Separate the short snapshot read from the atomic login write.

    Password hashing must hold neither a row lock nor a pooled connection. Snapshot
    reads therefore use and close one session, while ``transaction`` creates a fresh
    session whose context manager owns commit, rollback, and closure.
    """

    def __init__(self, session_factory: SessionFactory) -> None:
        """Use the process factory to create a distinct session for each scope."""
        self._session_factory = session_factory

    async def find_authentication_candidate(self, email: str) -> AuthenticationCandidate | None:
        """Return detached security fields after releasing the pooled connection.

        Returning from inside the context still runs its exit logic first, so the
        caller cannot begin Argon2 verification while this session remains open.
        """
        async with self._session_factory() as session:
            statement = _candidate_query().where(User.email == email)
            row = (await session.execute(statement)).one_or_none()
            return _to_candidate(row)

    @asynccontextmanager
    async def transaction(self) -> AsyncIterator[SqlAlchemyLoginTransaction]:
        """Yield a restricted adapter with automatic commit, rollback, and closure.

        A normal exit commits the locked recheck and session insert together. Any
        exception rolls both back, and the database session closes in either case.
        """
        async with self._session_factory.begin() as session:
            transaction = SqlAlchemyLoginTransaction(session)
            yield transaction
            await record_signin_day(session, transaction.new_session)


def _candidate_query():
    """Share one narrow projection between the snapshot and locked recheck."""
    return (
        select(
            User.id,
            User.password_hash,
            User.status,
            User.security_version,
            User.is_staff,
            User.password_failed_attempts,
            User.password_locked_until,
            (TwoFactorConfiguration.status == "active").label("two_factor_enabled"),
        )
        .select_from(User)
        .outerjoin(TwoFactorConfiguration, TwoFactorConfiguration.user_id == User.id)
    )


def _to_candidate(row) -> AuthenticationCandidate | None:
    """Detach database results from SQLAlchemy before entering application code.

    ``None`` preserves the generic unknown-account path; otherwise only security fields
    required by login are copied into the application-owned dataclass.
    """
    if row is None:
        return None
    return AuthenticationCandidate(
        user_id=row.id,
        password_hash=row.password_hash,
        status=row.status,
        security_version=row.security_version,
        is_staff=row.is_staff,
        two_factor_enabled=bool(row.two_factor_enabled),
        password_failed_attempts=row.password_failed_attempts,
        password_locked_until=row.password_locked_until,
    )


class SqlAlchemySessionLifecycleRepository:
    """Persist session validity, rotation, and revocation in short database scopes.

    Validation joins the named session to its owning account and checks every mutable
    condition directly. Mutations resolve the owner and lock the account before the
    session, matching other account-security workflows and avoiding inverted lock
    ordering. Refresh replacement and logout's revocation-plus-outbox insertion each
    commit atomically inside the repository-owned transaction.
    """

    def __init__(self, session_factory: SessionFactory) -> None:
        """Create a fresh SQLAlchemy scope for each validation or lifecycle operation."""
        self._session_factory = session_factory

    async def find_current_identity(
        self,
        claims: SessionValidationClaims,
        checked_at: datetime,
    ) -> CurrentSessionIdentity | None:
        """Validate uncached authority and commit one activity day in the same scope.

        Failed identity checks write nothing. Conflict-ignore deduplicates concurrent
        requests without touching account/session locks or caching security decisions.
        This records authenticated access, not downstream resource authorization.
        """

        async with self._session_factory.begin() as session:
            identity_row = (
                await session.execute(
                    select(
                        LoginSession.user_id,
                        LoginSession.id.label("session_id"),
                        LoginSession.expires_at,
                        User.security_version,
                        User.is_staff,
                    )
                    .join(User, User.id == LoginSession.user_id)
                    .where(
                        LoginSession.id == claims.session_id,
                        LoginSession.user_id == claims.user_id,
                        LoginSession.revoked_at.is_(None),
                        LoginSession.expires_at > checked_at,
                        User.status == "active",
                        User.security_version == claims.security_version,
                    )
                )
            ).one_or_none()
            if identity_row is not None:
                await session.execute(
                    insert(UserActivityDay)
                    .values(day=checked_at.astimezone(UTC).date(), user_id=claims.user_id)
                    .on_conflict_do_nothing()
                )
        return _to_current_session_identity(identity_row)

    async def rotate_refresh_token(
        self,
        presented_lookup_key: bytes,
        replacement_lookup_key: bytes,
        rotated_at: datetime,
    ) -> CurrentSessionIdentity | None:
        """Lock account then session and replace a still-current refresh lookup key."""

        async with self._session_factory.begin() as session:
            session_owner_id = await _find_session_owner_id(session, presented_lookup_key)
            account_security_state = await _lock_active_account(session, session_owner_id)

            if account_security_state is None:
                return None
            refreshable_session = await _lock_refreshable_session(
                session,
                presented_lookup_key,
                account_security_state.id,
                rotated_at,
            )
            if refreshable_session is None:
                return None

            await session.execute(
                update(LoginSession)
                .where(
                    LoginSession.id == refreshable_session.id,
                    LoginSession.refresh_token_hash == presented_lookup_key,
                )
                .values(
                    refresh_token_hash=replacement_lookup_key,
                    refreshed_at=rotated_at,
                )
            )
            return CurrentSessionIdentity(
                user_id=account_security_state.id,
                session_id=refreshable_session.id,
                security_version=account_security_state.security_version,
                is_staff=account_security_state.is_staff,
                expires_at=refreshable_session.expires_at,
            )

    async def revoke_session(
        self,
        presented_lookup_key: bytes,
        revoked_at: datetime,
    ) -> bool:
        """Revoke once and insert its outbox event in the same transaction."""

        async with self._session_factory.begin() as session:
            session_owner_id = await _find_session_owner_id(session, presented_lookup_key)
            account_security_state = await _lock_account(session, session_owner_id)
            if account_security_state is None:
                return False

            revoked_session_id = (
                await session.execute(
                    update(LoginSession)
                    .where(
                        LoginSession.user_id == account_security_state.id,
                        LoginSession.refresh_token_hash == presented_lookup_key,
                        LoginSession.revoked_at.is_(None),
                    )
                    .values(revoked_at=revoked_at, revocation_reason="logout")
                    .returning(LoginSession.id)
                )
            ).scalar_one_or_none()
            if revoked_session_id is None:
                return False

            session.add(
                new_session_revocation_event(
                    user_id=account_security_state.id,
                    session_id=revoked_session_id,
                    revoked_at=revoked_at,
                )
            )
            return True


async def _find_session_owner_id(
    session: AsyncSession,
    presented_lookup_key: bytes,
) -> UUID | None:
    """Resolve the owning account ID before taking locks in account-first order."""
    return await session.scalar(
        select(LoginSession.user_id).where(LoginSession.refresh_token_hash == presented_lookup_key)
    )


async def _lock_account(session: AsyncSession, user_id: UUID | None):
    """Lock an existing account before any session row."""
    if user_id is None:
        return None
    return (
        await session.execute(select(User).where(User.id == user_id).with_for_update())
    ).scalar_one_or_none()


async def _lock_active_account(session: AsyncSession, user_id: UUID | None):
    """Return a locked account only when it remains active."""
    account = await _lock_account(session, user_id)
    if account is None or account.status != "active":
        return None
    return account


async def _lock_refreshable_session(
    session: AsyncSession,
    presented_lookup_key: bytes,
    user_id: UUID,
    rotated_at: datetime,
):
    """Lock and return a session only while its presented token remains usable."""
    return (
        await session.execute(
            select(LoginSession)
            .where(
                LoginSession.user_id == user_id,
                LoginSession.refresh_token_hash == presented_lookup_key,
                LoginSession.revoked_at.is_(None),
                LoginSession.expires_at > rotated_at,
            )
            .with_for_update()
        )
    ).scalar_one_or_none()


def _to_current_session_identity(identity_row) -> CurrentSessionIdentity | None:
    """Detach the narrow joined projection from SQLAlchemy."""
    if identity_row is None:
        return None
    return CurrentSessionIdentity(
        user_id=identity_row.user_id,
        session_id=identity_row.session_id,
        security_version=identity_row.security_version,
        is_staff=identity_row.is_staff,
        expires_at=identity_row.expires_at,
    )
