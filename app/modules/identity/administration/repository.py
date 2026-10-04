"""Persist administrative account suspension through Users-owned PostgreSQL tables.

The application service owns authorization and transition policy. This adapter only
provides the account-first lock and the explicit writes that share one transaction:
account state, session revocations, audit history, and durable revocation events.
"""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import datetime
from uuid import UUID

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import SessionFactory
from app.modules.identity.administration.service import LockedAdministrativeAccount
from app.modules.identity.models import AccountAction, User
from app.modules.identity.models import Session as LoginSession
from app.modules.identity.sessions.revocation import new_session_revocation_event


class SqlAlchemyAccountSuspensionTransaction:
    """Execute the persistence steps selected by one staff suspension service call.

    The `FOR UPDATE` account lock deliberately comes before any session update, the
    same order used by login, refresh, and reset. It serializes competing security
    transitions and prevents deadlocks caused by taking session locks first. Event
    rows are only durable if the surrounding unit of work commits; later RabbitMQ
    delivery remains at-least-once and is not an immediate socket-close guarantee.
    """

    def __init__(self, session: AsyncSession) -> None:
        """Use the unit-of-work session without independently committing or closing it."""
        self._session = session

    async def lock_account(self, user_id: UUID) -> LockedAdministrativeAccount | None:
        """Lock the target account before reading or writing its session lifecycle."""
        row = (
            await self._session.execute(
                select(User.id, User.status, User.security_version)
                .where(User.id == user_id)
                .with_for_update()
            )
        ).one_or_none()
        if row is None:
            return None
        return LockedAdministrativeAccount(
            user_id=row.id,
            status=row.status,
            security_version=row.security_version,
        )

    async def mark_suspended(
        self,
        user_id: UUID,
        security_version: int,
        updated_at: datetime,
    ) -> None:
        """Write the status, version, and timestamp chosen after the account lock."""
        await self._session.execute(
            update(User)
            .where(User.id == user_id)
            .values(
                status="suspended",
                security_version=security_version,
                updated_at=updated_at,
            )
        )

    async def revoke_unrevoked_sessions(
        self,
        *,
        user_id: UUID,
        revoked_at: datetime,
        reason: str,
    ) -> list[UUID]:
        """Change only live sessions so retries cannot create duplicate revocation events."""
        return list(
            (
                await self._session.execute(
                    update(LoginSession)
                    .where(
                        LoginSession.user_id == user_id,
                        LoginSession.revoked_at.is_(None),
                    )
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
        """Stage one immutable audit record tied to the newly committed version."""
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

    def add_session_revocation_event(
        self,
        *,
        user_id: UUID,
        session_id: UUID,
        revoked_at: datetime,
    ) -> None:
        """Stage the maintained event shape only for a session changed in this transaction."""
        self._session.add(
            new_session_revocation_event(
                user_id=user_id,
                session_id=session_id,
                revoked_at=revoked_at,
            )
        )


class SqlAlchemyAccountSuspensionRepository:
    """Create a short atomic transaction for one account-suspension command.

    Each request receives a distinct database session. Normal exit commits every
    staged state and outbox row together; an authorization, persistence, or event
    staging failure rolls all of them back before the error reaches HTTP transport.
    """

    def __init__(self, session_factory: SessionFactory) -> None:
        """Retain the factory that supplies request-isolated Users database sessions."""
        self._session_factory = session_factory

    @asynccontextmanager
    async def transaction(self) -> AsyncIterator[SqlAlchemyAccountSuspensionTransaction]:
        """Commit a completed command or roll back every partial administrative write."""
        async with self._session_factory() as session, session.begin():
            yield SqlAlchemyAccountSuspensionTransaction(session)
