"""Claim and update durable session-revocation outbox rows in PostgreSQL.

This adapter owns row selection, locking, database time, and commit/rollback. It does
not publish events or decide retry policy; the application worker supplies those state
transitions while the context manager keeps the selected row locked.
"""

from contextlib import asynccontextmanager
from datetime import datetime, timedelta

from sqlalchemy import func, or_, select

from app.db.session import SessionFactory
from app.modules.identity.models import IdentityOutbox
from app.modules.identity.sessions.publisher import SessionRevocationPublication
from app.modules.identity.sessions.revocation import SESSION_REVOKED_EVENT_TYPE


class SqlAlchemySessionRevocationPublicationTransaction:
    """Apply one worker decision to a row whose transaction still owns its lock.

    ``claimed_at`` comes from PostgreSQL wall-clock time so publication, retry, and
    terminal timestamps are comparable across service processes. Methods mutate the
    ORM row only; the repository context commits all changes on successful exit and
    rolls them back if processing raises.
    """

    def __init__(self, row: IdentityOutbox, claimed_at: datetime) -> None:
        self._row = row
        self._claimed_at = claimed_at
        self.publication = SessionRevocationPublication(
            event_id=row.id,
            user_id=row.user_id,
            created_at=row.created_at,
            payload=row.payload,
            attempt_count=row.attempt_count,
        )

    def begin_attempt(self) -> int:
        """Increment the durable count immediately before broker I/O begins.

        The returned one-based number selects retry backoff. Invalid payloads never call
        this method because they did not consume a broker attempt.
        """
        self._row.attempt_count += 1
        return self._row.attempt_count

    async def mark_published(self) -> None:
        """Make broker confirmation terminal for this producer row.

        At-least-once delivery still permits a duplicate if RabbitMQ confirmed before
        the database commit was lost, so consumers must remain idempotent by event ID.
        """
        self._row.published_at = self._claimed_at
        self._row.last_error_code = None

    async def reschedule(self, delay: timedelta, error_code: str) -> None:
        """Make an ambiguous broker outcome eligible after a database-time delay.

        The payload and stable event ID remain unchanged so a later attempt represents
        the same committed logout decision rather than a newly generated event.
        """
        self._row.available_at = self._claimed_at + delay
        self._row.last_error_code = error_code

    async def mark_failed(self, error_code: str) -> None:
        """Terminate corrupt durable work that retrying cannot repair.

        This path is reserved for invalid committed payload shape. Broker failures are
        rescheduled instead because an active pre-logout socket may still require the
        valid event.
        """
        self._row.failed_at = self._claimed_at
        self._row.last_error_code = error_code


class SqlAlchemySessionRevocationPublicationRepository:
    """Select due revocation rows independently of other identity event types.

    The shared identity outbox also contains recovery events. Filtering by the exact
    versioned type preserves service-level ownership and lets both workers share the
    table without stealing each other's work.
    """

    def __init__(self, session_factory: SessionFactory) -> None:
        self._session_factory = session_factory

    @asynccontextmanager
    async def claim_next(self):
        """Yield the next due row under ``FOR UPDATE SKIP LOCKED``.

        Deterministic ordering makes retries inspectable, while ``SKIP LOCKED`` allows
        another Users process to claim different work instead of waiting. The row lock
        remains held across the worker's bounded broker call so only one process owns
        the publication decision; context exit commits or rolls it back atomically.
        """
        async with self._session_factory() as session, session.begin():
            claimed_at = await session.scalar(select(func.clock_timestamp()))
            if claimed_at is None:
                raise RuntimeError("PostgreSQL did not return its current time")
            row = await session.scalar(
                select(IdentityOutbox)
                .where(
                    IdentityOutbox.event_type == SESSION_REVOKED_EVENT_TYPE,
                    IdentityOutbox.published_at.is_(None),
                    IdentityOutbox.failed_at.is_(None),
                    or_(
                        IdentityOutbox.available_at <= claimed_at,
                        IdentityOutbox.available_at.is_(None),
                    ),
                )
                .order_by(IdentityOutbox.available_at, IdentityOutbox.id)
                .limit(1)
                .with_for_update(skip_locked=True)
            )
            if row is None:
                yield None
                return
            yield SqlAlchemySessionRevocationPublicationTransaction(row, claimed_at)
