"""Claim and transition recovery outbox rows in short, bounded transactions.

Each claim holds a PostgreSQL row lock while one RabbitMQ publish waits for its strict
timeout. This ordering prevents request replacement from erasing a row during publish.
``SKIP LOCKED`` lets multiple service instances work independently, while a process
crash rolls the transaction back so the same stable event can be retried.
"""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import datetime, timedelta

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import SessionFactory
from app.modules.identity.models import IdentityOutbox
from app.modules.identity.recovery.publisher import (
    RECOVERY_EXPIRED_ERROR,
    RecoveryPublication,
)
from app.modules.identity.recovery.service import RECOVERY_EVENT_TYPE


class SqlAlchemyRecoveryPublicationTransaction:
    """Own one locked row until its broker outcome and database state agree."""

    def __init__(
        self,
        session: AsyncSession,
        row: IdentityOutbox,
        claimed_at: datetime,
    ) -> None:
        """Bind state transitions to the session that still owns the claimed row lock."""
        self._session = session
        self._row = row
        self._attempt_started = False
        self._completed = False
        self.publication = RecoveryPublication(
            event_id=row.id,
            user_id=row.user_id,
            created_at=row.created_at,
            expires_at=row.expires_at,
            payload=row.payload,
            encrypted_payload=row.encrypted_payload,
            encryption_key_id=row.encryption_key_id,
            attempt_count=row.attempt_count,
            claimed_at=claimed_at,
        )

    def begin_attempt(self) -> int:
        """Count only work that reached the broker adapter boundary."""
        self._ensure_open()
        if self._attempt_started:
            raise RuntimeError("recovery publication attempt already started")
        self._attempt_started = True
        self._row.attempt_count += 1
        return self._row.attempt_count

    async def mark_published(self) -> None:
        """Make confirmation terminal and remove ciphertext from producer storage."""
        self._ensure_attempt_started()
        self._row.published_at = await self._database_now()
        self._row.encrypted_payload = None
        self._row.encryption_key_id = None
        self._row.last_error_code = None
        self._completed = True

    async def reschedule(self, delay: timedelta, error_code: str) -> None:
        """Use database time to keep a retry only when it precedes reset expiry."""
        self._ensure_attempt_started()
        now = await self._database_now()
        expires_at = self._row.expires_at
        if expires_at is None or now + delay >= expires_at:
            self._terminal(now, RECOVERY_EXPIRED_ERROR)
        else:
            self._row.available_at = now + delay
            self._row.last_error_code = error_code
            self._completed = True

    async def mark_failed(self, error_code: str) -> None:
        """End invalid or expired work without counting a broker attempt."""
        self._ensure_open()
        self._terminal(await self._database_now(), error_code)

    async def _database_now(self) -> datetime:
        """Use wall-clock PostgreSQL time rather than transaction-start time."""
        value = await self._session.scalar(select(func.clock_timestamp()))
        if value is None:
            raise RuntimeError("PostgreSQL did not return its current time")
        return value

    def _terminal(self, failed_at: datetime, error_code: str) -> None:
        self._row.failed_at = failed_at
        self._row.encrypted_payload = None
        self._row.encryption_key_id = None
        self._row.last_error_code = error_code
        self._completed = True

    def _ensure_attempt_started(self) -> None:
        self._ensure_open()
        if not self._attempt_started:
            raise RuntimeError("recovery publication attempt has not started")

    def _ensure_open(self) -> None:
        if self._completed:
            raise RuntimeError("recovery publication transaction is already complete")


class SqlAlchemyRecoveryPublicationRepository:
    """Claim due recovery rows while allowing multiple publishers to make progress.

    ``FOR UPDATE SKIP LOCKED`` gives one worker exclusive ownership of a row without
    making peers wait behind it. The transaction stays open for one timeout-bounded
    broker call because the current schema has no lease; rollback after a process or
    commit failure makes the same stable event eligible again.
    """

    def __init__(self, session_factory: SessionFactory) -> None:
        """Create an isolated transaction for every claimed publication row."""
        self._session_factory = session_factory

    @asynccontextmanager
    async def claim_next(
        self,
    ) -> AsyncIterator[SqlAlchemyRecoveryPublicationTransaction | None]:
        """Keep one row lock until the caller records its bounded publication outcome."""
        async with self._session_factory() as session, session.begin():
            claimed_at = await session.scalar(select(func.clock_timestamp()))
            if claimed_at is None:
                raise RuntimeError("PostgreSQL did not return its current time")
            row = await session.scalar(self._due_row_query(claimed_at))
            if row is None:
                yield None
                return
            yield SqlAlchemyRecoveryPublicationTransaction(session, row, claimed_at)

    @staticmethod
    def _due_row_query(claimed_at: datetime):
        """Order retryable and expiring rows deterministically for bounded polling."""
        return (
            select(IdentityOutbox)
            .where(
                IdentityOutbox.event_type == RECOVERY_EVENT_TYPE,
                IdentityOutbox.published_at.is_(None),
                IdentityOutbox.failed_at.is_(None),
                or_(
                    IdentityOutbox.available_at <= claimed_at,
                    IdentityOutbox.expires_at <= claimed_at,
                ),
            )
            .order_by(IdentityOutbox.available_at, IdentityOutbox.id)
            .limit(1)
            .with_for_update(skip_locked=True)
        )
