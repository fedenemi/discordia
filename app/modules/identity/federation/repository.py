"""Persist Google identity links and single-use login attempts in PostgreSQL.

Account locks use the same order as password login, refresh and security changes.
Unique constraints arbitrate concurrent new emails and provider subjects. Challenge
consumption and session insertion share the transaction, so a failed commit grants
no session and does not leave a partial account or identity link behind.
"""

from contextlib import asynccontextmanager
from datetime import datetime, timedelta
from uuid import UUID, uuid4

from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import SessionFactory
from app.modules.identity.federation.service import (
    FederationAccount,
    FederationConflictError,
    GoogleIdentity,
)
from app.modules.identity.metrics.repository import record_signin_day
from app.modules.identity.models import FederatedIdentity, FederatedLoginAttempt, Profile, User
from app.modules.identity.models import Session as LoginSession
from app.modules.identity.sessions.login import NewSession


def _account(user: User, profile: Profile, linked: bool) -> FederationAccount:
    """Detach values so no lazy ORM access can retain a connection during verification."""
    return FederationAccount(
        user.id,
        user.email,
        profile.display_name,
        user.password_hash,
        user.status,
        user.security_version,
        user.is_staff,
        linked,
    )


class SqlAlchemyFederationTransaction:
    """Keep account/session writes visible while the unit of work owns commit."""

    def __init__(self, session: AsyncSession) -> None:
        self._session = session
        self.new_session: NewSession | None = None

    async def lock_account(self, user_id: UUID, subject: str) -> FederationAccount | None:
        """Lock account security first, matching every other credential mutation."""
        row = (
            await self._session.execute(
                select(User, Profile)
                .join(Profile)
                .where(User.id == user_id)
                .with_for_update(of=User)
            )
        ).one_or_none()
        if row is None:
            return None
        linked_id = await self._session.scalar(
            select(FederatedIdentity.user_id).where(
                FederatedIdentity.provider == "google", FederatedIdentity.subject == subject
            )
        )
        return _account(*row, linked=linked_id == user_id)

    async def create_account(self, user_id: UUID, identity: GoogleIdentity) -> FederationAccount:
        """Create no password; the email constraint selects one concurrent winner."""
        winner = await self._session.scalar(
            insert(User)
            .values(
                id=user_id,
                email=identity.email,
                password_hash=None,
            )
            .on_conflict_do_nothing(constraint="uq_users_email")
            .returning(User.id)
        )
        if winner is None:
            raise FederationConflictError
        self._session.add(Profile(user_id=user_id, display_name=identity.display_name))
        return FederationAccount(
            user_id, identity.email, identity.display_name, None, "active", 1, False, False
        )

    async def link_identity(self, user_id: UUID, subject: str) -> bool:
        """Never replace a linked Google identity or move a subject to another user."""
        winner = await self._session.scalar(
            insert(FederatedIdentity)
            .values(id=uuid4(), user_id=user_id, provider="google", subject=subject)
            .on_conflict_do_nothing()
            .returning(FederatedIdentity.user_id)
        )
        if winner is not None:
            return winner == user_id
        existing = await self._session.scalar(
            select(FederatedIdentity.user_id).where(
                FederatedIdentity.provider == "google", FederatedIdentity.subject == subject
            )
        )
        return existing == user_id

    async def consume_challenge(self, nonce: str, now: datetime) -> bool:
        """A conditional DELETE admits one winner and rolls back with a failed login."""
        consumed = await self._session.scalar(
            delete(FederatedLoginAttempt)
            .where(
                FederatedLoginAttempt.nonce == nonce,
                FederatedLoginAttempt.expires_at > now,
            )
            .returning(FederatedLoginAttempt.nonce)
        )
        return consumed is not None

    def add_session(self, session: NewSession) -> None:
        """Stage the same hashed refresh credential and expiry as password login."""
        self.new_session = session
        self._session.add(
            LoginSession(
                id=session.session_id,
                user_id=session.user_id,
                refresh_token_hash=session.refresh_token_hash,
                created_at=session.created_at,
                expires_at=session.expires_at,
            )
        )


class SqlAlchemyFederationUnitOfWork:
    """Own short snapshot reads and the later atomic login transaction."""

    def __init__(self, session_factory: SessionFactory) -> None:
        self._session_factory = session_factory

    async def create_challenge(self, nonce: str, now: datetime) -> None:
        """Prune at most 100 expired attempts without adding a cleanup worker.

        Concurrent creators may prune the same rows; neither can consume an unexpired
        attempt. The expiry index bounds discovery and one transaction owns cleanup
        plus insertion. Only successful login consumes an active challenge.
        """
        async with self._session_factory.begin() as session:
            expired = (
                select(FederatedLoginAttempt.nonce)
                .where(FederatedLoginAttempt.expires_at <= now)
                .order_by(FederatedLoginAttempt.expires_at)
                .limit(100)
            )
            await session.execute(
                delete(FederatedLoginAttempt).where(FederatedLoginAttempt.nonce.in_(expired))
            )
            session.add(
                FederatedLoginAttempt(
                    nonce=nonce, created_at=now, expires_at=now + timedelta(minutes=5)
                )
            )

    async def find_account(self, subject: str, email: str) -> FederationAccount | None:
        """Resolve stable Google subject first; email is only the initial-link candidate."""
        async with self._session_factory() as session:
            linked = await session.scalar(
                select(FederatedIdentity.user_id).where(
                    FederatedIdentity.provider == "google", FederatedIdentity.subject == subject
                )
            )
            condition = User.id == linked if linked is not None else User.email == email
            row = (
                await session.execute(select(User, Profile).join(Profile).where(condition))
            ).one_or_none()
            return _account(*row, linked=linked is not None) if row is not None else None

    @asynccontextmanager
    async def transaction(self):
        """Commit all login writes together; exceptions undo account, link and consumption."""
        async with self._session_factory.begin() as session:
            transaction = SqlAlchemyFederationTransaction(session)
            yield transaction
            await record_signin_day(session, transaction.new_session)
