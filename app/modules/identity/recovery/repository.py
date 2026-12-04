"""Implement recovery database operations behind short SQLAlchemy units of work.

Issuance and consumption services decide their workflows. This adapter supplies their
account-first locks, explicit reads and writes, atomic commit, and rollback without
performing network I/O or retaining bearer plaintext.
"""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import datetime
from uuid import UUID

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import SessionFactory
from app.modules.identity.models import IdentityOutbox, PasswordResetToken, User
from app.modules.identity.models import Session as LoginSession
from app.modules.identity.recovery.reset import LockedResetToken, PasswordResetTransaction
from app.modules.identity.recovery.service import (
    RECOVERY_EVENT_TYPE,
    NewRecoveryRequest,
    RecoveryAccount,
)
from app.modules.identity.sessions.revocation import new_session_revocation_event


class SqlAlchemyRecoveryTransaction:
    """Apply issuance writes after taking the account security serialization lock.

    The application owns eligibility and throttle policy; this adapter keeps the
    account lock while it revokes a predecessor, erases unpublished protected work,
    and stages the replacement token plus outbox row. The unit of work commits those
    changes together, so failure restores the predecessor rather than stranding either
    a usable token or an unmatched delivery intent.
    """

    def __init__(self, session: AsyncSession) -> None:
        """Use the caller-owned session without independently committing or closing it."""
        self._session = session

    async def lock_account(self, email: str) -> RecoveryAccount | None:
        """Lock the matching account before evaluating state or issuing credentials."""
        row = (
            await self._session.execute(
                select(User.id, User.email, User.status)
                .where(User.email == email)
                .with_for_update()
            )
        ).one_or_none()
        if row is None:
            return None
        return RecoveryAccount(user_id=row.id, email=row.email, status=row.status)

    async def latest_request_at(self, user_id: UUID) -> datetime | None:
        """Read the newest request timestamp while the owning account remains locked."""
        return await self._session.scalar(
            select(PasswordResetToken.created_at)
            .where(PasswordResetToken.user_id == user_id)
            .order_by(PasswordResetToken.created_at.desc(), PasswordResetToken.id.desc())
            .limit(1)
        )

    async def revoke_outstanding(self, user_id: UUID, revoked_at: datetime) -> None:
        """End each predecessor and erase any unpublished protected email work."""
        await self._session.execute(
            update(PasswordResetToken)
            .where(
                PasswordResetToken.user_id == user_id,
                PasswordResetToken.consumed_at.is_(None),
                PasswordResetToken.revoked_at.is_(None),
            )
            .values(revoked_at=revoked_at)
        )
        await self._session.execute(
            update(IdentityOutbox)
            .where(
                IdentityOutbox.user_id == user_id,
                IdentityOutbox.event_type == RECOVERY_EVENT_TYPE,
                IdentityOutbox.published_at.is_(None),
                IdentityOutbox.failed_at.is_(None),
            )
            .values(
                encrypted_payload=None,
                encryption_key_id=None,
                failed_at=revoked_at,
                last_error_code="recovery_superseded",
            )
        )

    def add(self, recovery_request: NewRecoveryRequest) -> None:
        """Stage reset-token and protected outbox rows with identical lifecycle times."""
        envelope = recovery_request.envelope
        self._session.add_all(
            [
                PasswordResetToken(
                    id=recovery_request.reset_id,
                    user_id=recovery_request.user_id,
                    token_hash=recovery_request.token_hash,
                    created_at=recovery_request.created_at,
                    expires_at=recovery_request.expires_at,
                ),
                IdentityOutbox(
                    id=recovery_request.event_id,
                    user_id=recovery_request.user_id,
                    event_type=RECOVERY_EVENT_TYPE,
                    payload={
                        "reset_id": str(recovery_request.reset_id),
                        "expires_at": recovery_request.expires_at.isoformat(),
                        "protected_envelope": {
                            "version": envelope.version,
                            "nonce": envelope.nonce,
                        },
                    },
                    encrypted_payload=envelope.ciphertext,
                    encryption_key_id=envelope.key_id,
                    created_at=recovery_request.created_at,
                    expires_at=recovery_request.expires_at,
                    available_at=recovery_request.created_at,
                ),
            ]
        )


class SqlAlchemyRecoveryUnitOfWork:
    """Create isolated sessions and commit only completed recovery workflows."""

    def __init__(self, session_factory: SessionFactory) -> None:
        """Create a separate short transaction for each accepted recovery attempt."""
        self._session_factory = session_factory

    @asynccontextmanager
    async def transaction(self) -> AsyncIterator[SqlAlchemyRecoveryTransaction]:
        """Commit all recovery rows together or roll back on any failure."""
        async with self._session_factory() as session, session.begin():
            yield SqlAlchemyRecoveryTransaction(session)


class SqlAlchemyPasswordResetTransaction(PasswordResetTransaction):
    """Expose reset writes without hiding their security order in persistence.

    The application first discovers the candidate owner, then locks the account before
    this adapter locks the token. It explicitly requests token consumption, password
    replacement, security-version advancement, session revocation, and outbox events;
    the transaction keeps every one of those effects atomic without deciding policy.
    """

    def __init__(self, session: AsyncSession) -> None:
        """Retain the active reset transaction while the application directs its writes."""
        self._session = session

    async def find_account_id(
        self,
        *,
        reset_id: UUID,
        token_lookup_key: bytes,
    ) -> UUID | None:
        """Resolve a candidate owner without locking a token before its account."""
        return await self._session.scalar(
            select(PasswordResetToken.user_id).where(
                PasswordResetToken.id == reset_id,
                PasswordResetToken.token_hash == token_lookup_key,
            )
        )

    async def lock_account(self, user_id: UUID) -> bool:
        """Lock the account row and report whether it still exists."""
        locked_id = await self._session.scalar(
            select(User.id).where(User.id == user_id).with_for_update()
        )
        return locked_id is not None

    async def lock_token(
        self,
        *,
        reset_id: UUID,
        user_id: UUID,
    ) -> LockedResetToken | None:
        """Lock a reset row and return persistence state without interpreting it."""
        row = (
            await self._session.execute(
                select(
                    PasswordResetToken.token_hash,
                    PasswordResetToken.expires_at,
                    PasswordResetToken.consumed_at,
                    PasswordResetToken.revoked_at,
                )
                .where(
                    PasswordResetToken.id == reset_id,
                    PasswordResetToken.user_id == user_id,
                )
                .with_for_update()
            )
        ).one_or_none()
        if row is None:
            return None
        return LockedResetToken(
            lookup_key=row.token_hash,
            expires_at=row.expires_at,
            consumed_at=row.consumed_at,
            revoked_at=row.revoked_at,
        )

    async def mark_token_consumed(self, reset_id: UUID, consumed_at: datetime) -> None:
        """Write the consumption timestamp on the already locked reset row."""
        await self._session.execute(
            update(PasswordResetToken)
            .where(PasswordResetToken.id == reset_id)
            .values(consumed_at=consumed_at)
        )

    async def update_password(
        self,
        user_id: UUID,
        password_hash: str,
        updated_at: datetime,
    ) -> None:
        """Write the new password hash and account timestamp, and lift any login lockout.

        The reset link proved control of the mailbox and the guessed password no
        longer exists, so earlier failures say nothing about the new one. Clearing
        them here also gives a locked-out owner a way back in without waiting.
        """
        await self._session.execute(
            update(User)
            .where(User.id == user_id)
            .values(
                password_hash=password_hash,
                updated_at=updated_at,
                password_failed_attempts=0,
                password_locked_until=None,
            )
        )

    async def increment_security_version(self, user_id: UUID) -> None:
        """Increment the persisted version without choosing when that is required."""
        await self._session.execute(
            update(User)
            .where(User.id == user_id)
            .values(security_version=User.security_version + 1)
        )

    async def revoke_unrevoked_sessions(
        self,
        *,
        user_id: UUID,
        revoked_at: datetime,
        reason: str,
    ) -> list[UUID]:
        """Update unrevoked rows and return precisely which session IDs changed."""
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

    def add_session_revocation_event(
        self,
        *,
        user_id: UUID,
        session_id: UUID,
        revoked_at: datetime,
    ) -> None:
        """Stage a durable event using the shared session-revocation shape."""
        self._session.add(
            new_session_revocation_event(
                user_id=user_id,
                session_id=session_id,
                revoked_at=revoked_at,
            )
        )


class SqlAlchemyPasswordResetUnitOfWork:
    """Create password-reset transactions and commit only successful orchestration."""

    def __init__(self, session_factory: SessionFactory) -> None:
        """Create one atomic database scope for the complete password-security change."""
        self._session_factory = session_factory

    @asynccontextmanager
    async def transaction(self) -> AsyncIterator[SqlAlchemyPasswordResetTransaction]:
        """Commit on normal exit and roll back application or persistence failures."""
        async with self._session_factory() as session, session.begin():
            yield SqlAlchemyPasswordResetTransaction(session)
