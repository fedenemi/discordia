"""Persist password-reset tokens and protected recovery work atomically.

The unit of work owns one short SQLAlchemy transaction. It locks the account before
checking the throttle window, revokes any outstanding predecessor, and stages the new
token plus outbox rows without performing network I/O or retaining bearer plaintext.
"""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import datetime
from uuid import UUID

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import SessionFactory
from app.modules.identity.models import IdentityOutbox, PasswordResetToken, User
from app.modules.identity.recovery.service import (
    RECOVERY_EVENT_TYPE,
    NewRecoveryRequest,
    RecoveryAccount,
)


class SqlAlchemyRecoveryTransaction:
    """Apply ordered recovery writes within a caller-owned database transaction."""

    def __init__(self, session: AsyncSession) -> None:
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
        self._session_factory = session_factory

    @asynccontextmanager
    async def transaction(self) -> AsyncIterator[SqlAlchemyRecoveryTransaction]:
        """Commit all recovery rows together or roll back on any failure."""
        async with self._session_factory() as session, session.begin():
            yield SqlAlchemyRecoveryTransaction(session)
