"""Publish committed session revocations for already-established connections.

Logout correctness does not depend on this worker: Users commits mutable session state
and the revocation outbox row atomically, so Gateway rejects new requests immediately.
The worker retries the durable row until RabbitMQ accepts the versioned public event;
Communications uses that event to close sockets upgraded before the commit.
"""

import asyncio
import json
import logging
import time
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Protocol
from uuid import UUID

from app.db.outbox_wake import wait_for_outbox_work
from app.modules.identity.sessions.revocation import SESSION_REVOKED_EVENT_TYPE

logger = logging.getLogger(__name__)

_RETRY_DELAYS_SECONDS = (1, 2, 4, 8, 16, 30, 60)


@dataclass(frozen=True)
class SessionRevocationPublication:
    """Expose immutable data copied from one locked identity-outbox row.

    ``attempt_count`` belongs to durable retry state, while ``created_at`` is the event
    occurrence time already committed with logout. The public payload contains stable
    identifiers and revocation time only; refresh tokens, access tokens, email, and
    other account data must never cross this event boundary.
    """

    event_id: UUID
    user_id: UUID
    created_at: datetime
    payload: dict[str, object]
    attempt_count: int


@dataclass(frozen=True)
class SerializedSessionRevocationEvent:
    """Carry the complete validated wire representation to the transport adapter.

    Separating serialization from AMQP keeps contract validation in the owning Users
    module. The adapter receives safe metadata and bytes and cannot accidentally derive
    an event from mutable ORM state after the row lock is released.
    """

    event_id: UUID
    event_type: str
    occurred_at: datetime
    body: bytes


class SessionRevocationPublicationTransaction(Protocol):
    """Record exactly one publication outcome while retaining the row lock.

    The transaction begins an attempt immediately before external I/O, then records
    confirmation, a due retry, or terminal invalid data in the same database scope.
    Holding the lock prevents two worker processes from publishing the same due row
    concurrently; at-least-once delivery still requires consumers to be idempotent.
    """

    publication: SessionRevocationPublication

    def begin_attempt(self) -> int: ...

    async def mark_published(self) -> None: ...

    async def reschedule(self, delay: timedelta, error_code: str) -> None: ...

    async def mark_failed(self, error_code: str) -> None: ...


class SessionRevocationPublicationRepository(Protocol):
    """Claim one due durable revocation without blocking another worker.

    The returned context manager owns both the PostgreSQL transaction and row lock.
    Exiting commits the outcome or rolls it back on failure, so a crash cannot leave an
    in-memory claim that hides durable work.
    """

    def claim_next(
        self,
    ) -> AbstractAsyncContextManager[SessionRevocationPublicationTransaction | None]: ...


class SessionRevocationEventPublisher(Protocol):
    """Confirm broker acceptance of an already-serialized public event.

    Success means RabbitMQ accepted and routed the event, not that every
    Communications process has already closed its socket. Any ambiguous transport
    outcome raises and leaves the durable worker responsible for retry.
    """

    async def publish(self, event: SerializedSessionRevocationEvent) -> None: ...


class SessionRevocationPublisherWorker:
    """Drain committed logout events with bounded, at-least-once publication.

    One row remains locked during one bounded broker attempt. Transient failures use a
    capped backoff recorded in PostgreSQL; malformed durable payloads become terminal
    instead of poisoning every poll. Stable event IDs and idempotent Communications
    eviction make the confirm-before-database-commit duplicate window safe.
    """

    def __init__(
        self,
        *,
        repository: SessionRevocationPublicationRepository,
        event_publisher: SessionRevocationEventPublisher,
        batch_size: int,
        poll_interval_seconds: float,
        wake: asyncio.Event | None = None,
    ) -> None:
        self._repository = repository
        self._event_publisher = event_publisher
        self._batch_size = batch_size
        self._poll_interval_seconds = poll_interval_seconds
        self._wake = wake
        self._retry_at: float | None = None
        self._stop_requested = asyncio.Event()

    async def run(self) -> None:
        """Publish due work until the application requests a clean shutdown.

        The loop sleeps until a committed outbox insert wakes it, a retry it
        scheduled itself becomes due, or the configured interval elapses. That
        interval is only a safety sweep for a missed notification, so an idle
        process no longer queries the outbox every second. A failure is logged by
        type without exposing event content and does not terminate the worker;
        a full batch loops immediately to drain backlog.
        """
        while not self._stop_requested.is_set():
            if self._retry_at is not None and self._retry_at <= time.monotonic():
                self._retry_at = None
            processed = 0
            try:
                processed = await self.run_once()
            except Exception as failure:
                logger.error(
                    "Session revocation publisher poll failed failure_type=%s",
                    type(failure).__name__,
                )
            if processed < self._batch_size:
                await wait_for_outbox_work(self._stop_requested, self._wake, self._idle_timeout())

    def _idle_timeout(self) -> float:
        """Sleep no longer than the safety sweep or the next retry this loop scheduled.

        Rescheduling a row emits no notification, so the loop remembers when its
        own earliest retry is due. A retry scheduled by another process or before
        a restart is covered by the safety sweep instead.
        """
        if self._retry_at is None:
            return self._poll_interval_seconds
        return min(self._poll_interval_seconds, max(self._retry_at - time.monotonic(), 0))

    def _remember_retry(self, delay: timedelta) -> None:
        due = time.monotonic() + delay.total_seconds()
        self._retry_at = due if self._retry_at is None else min(self._retry_at, due)

    async def run_once(self) -> int:
        """Process a bounded number of independently locked revocation rows.

        Each repository context commits before the next claim, avoiding one long
        transaction across a batch. The return value tells the polling loop whether it
        exhausted the batch or reached an empty durable queue.
        """
        processed = 0
        while processed < self._batch_size:
            async with self._repository.claim_next() as transaction:
                if transaction is None:
                    break
                await self._process(transaction)
            processed += 1
        return processed

    def stop(self) -> None:
        """Signal shutdown and wake an idle poll without cancelling database work.

        The factory awaits :meth:`run`, allowing the current bounded publication
        attempt to record its outcome before RabbitMQ and PostgreSQL are closed.
        """
        self._stop_requested.set()

    async def _process(self, transaction: SessionRevocationPublicationTransaction) -> None:
        """Translate one locked row into a terminal, retry, or published state.

        Validation precedes ``begin_attempt`` because corrupt durable data never
        reached the broker boundary. Every broker exception is treated as ambiguous and
        retryable; no exception text is persisted because it may contain provider
        details, and the stable error code is sufficient for operations.
        """
        try:
            event = serialize_session_revocation_event(transaction.publication)
        except (KeyError, TypeError, ValueError):
            await transaction.mark_failed("invalid_session_revocation_event")
            return
        attempt = transaction.begin_attempt()
        try:
            await self._event_publisher.publish(event)
        except Exception as failure:
            delay = timedelta(seconds=_RETRY_DELAYS_SECONDS[min(attempt - 1, 6)])
            await transaction.reschedule(delay, "rabbitmq_unavailable")
            self._remember_retry(delay)
            logger.warning(
                "Session revocation publication will retry event_id=%s failure_type=%s",
                transaction.publication.event_id,
                type(failure).__name__,
            )
            return
        await transaction.mark_published()


def serialize_session_revocation_event(
    publication: SessionRevocationPublication,
) -> SerializedSessionRevocationEvent:
    """Rebuild the canonical public event from committed outbox data.

    UUID and timestamp parsing rejects corrupt database payloads before AMQP. The body
    is compact and deterministically keyed for inspectability, but the stable event ID—not
    byte identity—is the duplicate key consumers must use under at-least-once delivery.
    Only user ID, session ID, and revocation time are intentionally disclosed.
    """
    user_id = UUID(str(publication.payload["user_id"]))
    session_id = UUID(str(publication.payload["session_id"]))
    revoked_at = datetime.fromisoformat(str(publication.payload["revoked_at"]))
    body = json.dumps(
        {
            "id": str(publication.event_id),
            "type": SESSION_REVOKED_EVENT_TYPE,
            "occurred_at": publication.created_at.isoformat(),
            "payload": {
                "user_id": str(user_id),
                "session_id": str(session_id),
                "revoked_at": revoked_at.isoformat(),
            },
        },
        separators=(",", ":"),
        sort_keys=True,
    ).encode("utf-8")
    return SerializedSessionRevocationEvent(
        event_id=publication.event_id,
        event_type=SESSION_REVOKED_EVENT_TYPE,
        occurred_at=publication.created_at,
        body=body,
    )
