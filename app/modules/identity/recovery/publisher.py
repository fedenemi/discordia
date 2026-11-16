"""Move committed recovery-email work from Users PostgreSQL to RabbitMQ.

This is an outbound background module, not the RabbitMQ broker and not the HTTP handler
that receives a request through Gateway. The request path ends after it atomically
stores the reset-token hash and encrypted delivery intent in the outbox. This module
later polls that outbox and asks a RabbitMQ client adapter to publish each due event.

A broker confirmation means RabbitMQ accepted and routed the event; it does not mean
Notifications consumed it or sent an email. Confirmed work is marked published, while
failed publication stays durable for a later retry. Stable event IDs make the
unavoidable confirm-before-database-commit crash window safe for at-least-once delivery.
"""

import asyncio
import base64
import binascii
import json
import logging
import time
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Protocol
from uuid import UUID

from app.db.outbox_wake import wait_for_outbox_work
from app.modules.identity.recovery.service import (
    RECOVERY_ENVELOPE_VERSION,
    RECOVERY_EVENT_TYPE,
)

logger = logging.getLogger(__name__)

RECOVERY_PUBLISH_ERROR = "rabbitmq_unavailable"
RECOVERY_EXPIRED_ERROR = "recovery_expired"
RECOVERY_INVALID_ERROR = "invalid_recovery_event"
_RETRY_DELAYS_SECONDS = (1, 2, 4, 8, 16, 30, 60)


class InvalidRecoveryPublicationError(ValueError):
    """Identify corrupt outbox state without exposing its protected contents."""


@dataclass(frozen=True)
class RecoveryPublication:
    """Hold one locked outbox row and the database time used for its decision.

    The repository keeps the row lock across one timeout-bounded publish so a newer
    recovery request cannot erase or supersede the protected bytes while they are in
    flight. Those bytes encrypt both the recipient address and the reset bearer; bearer
    exposure permits a password change until expiry. The worker never decrypts them.

    ``claimed_at`` comes from PostgreSQL and governs expiry and retry decisions across
    instances. A broker confirmation is not final email delivery, and a crash before
    the surrounding transaction commits may publish this stable event again.
    """

    event_id: UUID
    user_id: UUID
    created_at: datetime
    expires_at: datetime | None
    payload: dict[str, object]
    encrypted_payload: bytes | None
    encryption_key_id: str | None
    attempt_count: int
    claimed_at: datetime


@dataclass(frozen=True)
class SerializedRecoveryEvent:
    """Carry safe broker metadata separately from the opaque JSON body."""

    event_id: UUID
    event_type: str
    occurred_at: datetime
    body: bytes


class RecoveryPublicationTransaction(Protocol):
    """Mutate one row while its PostgreSQL lock remains owned by the caller."""

    publication: RecoveryPublication

    def begin_attempt(self) -> int:
        """Increment and return the number of the broker attempt about to start."""
        ...

    async def mark_published(self) -> None:
        """Record broker confirmation and erase protected material."""
        ...

    async def reschedule(self, delay: timedelta, error_code: str) -> None:
        """Retain protected material for a due retry, or expire it if time ran out."""
        ...

    async def mark_failed(self, error_code: str) -> None:
        """Record an explicit terminal outcome and erase protected material."""
        ...


class RecoveryPublicationRepository(Protocol):
    """Claim one due row with a lock held through its bounded publish attempt."""

    def claim_next(
        self,
    ) -> AbstractAsyncContextManager[RecoveryPublicationTransaction | None]:
        """Yield the next due recovery publication, or ``None`` when no work is due."""
        ...


class RecoveryEventPublisher(Protocol):
    """Define the outbound boundary from the worker to a RabbitMQ client adapter.

    Implementations speak to the broker; they are not the broker itself and do not
    consume recovery events. Returning proves only that RabbitMQ confirmed and routed
    the persistent message.
    """

    async def publish(self, event: SerializedRecoveryEvent) -> None:
        """Raise when the event was not confirmed and routable."""
        ...


class RecoveryPublisherWorker:
    """Carry durable recovery work from the Users outbox to RabbitMQ in the background.

    Gateway never calls this worker. Gateway routes the original HTTP recovery request
    to the Users router, and that request commits an encrypted outbox row before
    returning ``202``. When publication is enabled, the Users application starts this
    worker as a long-running task. It periodically claims due rows from PostgreSQL,
    serializes the Notifications event, and delegates the AMQP operation to
    ``RecoveryEventPublisher``.

    The worker is neither RabbitMQ nor a consumer. On broker confirmation it marks the
    row published; on a temporary failure it schedules a retry; and on invalid or
    expired work it records a terminal failure and erases protected bytes. A successful
    publish does not prove that Notifications consumed the message or SMTP sent mail.
    """

    def __init__(
        self,
        *,
        repository: RecoveryPublicationRepository,
        event_publisher: RecoveryEventPublisher,
        batch_size: int,
        poll_interval_seconds: float,
        wake: asyncio.Event | None = None,
    ) -> None:
        """Retain the safety-sweep policy and one durable repository-to-broker path."""
        self._repository = repository
        self._event_publisher = event_publisher
        self._batch_size = batch_size
        self._poll_interval_seconds = poll_interval_seconds
        self._wake = wake
        self._retry_at: float | None = None
        self._stop_requested = asyncio.Event()

    async def run(self) -> None:
        """Publish due outbox work until the Users application requests shutdown.

        Between batches the loop sleeps until a committed insert wakes it, its own
        earliest retry is due, or the safety-sweep interval elapses.
        """
        while not self._stop_requested.is_set():
            if self._retry_at is not None and self._retry_at <= time.monotonic():
                self._retry_at = None
            processed = 0
            try:
                processed = await self.run_once()
            except Exception as failure:
                logger.error(
                    "Recovery publisher poll failed failure_type=%s",
                    type(failure).__name__,
                )
            if processed < self._batch_size:
                await self._wait_for_next_poll()

    async def run_once(self) -> int:
        """Process at most one configured batch and return the number of locked rows."""
        processed = 0
        while processed < self._batch_size:
            async with self._repository.claim_next() as transaction:
                if transaction is None:
                    break
                await self._process(transaction)
            processed += 1
        return processed

    def stop(self) -> None:
        """Wake the polling loop so lifespan shutdown can wait for a clean exit."""
        self._stop_requested.set()

    async def _process(self, transaction: RecoveryPublicationTransaction) -> None:
        publication = transaction.publication
        if publication.expires_at is not None and publication.expires_at <= publication.claimed_at:
            await transaction.mark_failed(RECOVERY_EXPIRED_ERROR)
            return
        try:
            event = serialize_recovery_event(publication)
        except (InvalidRecoveryPublicationError, TypeError, ValueError):
            await transaction.mark_failed(RECOVERY_INVALID_ERROR)
            logger.error("Recovery publication is invalid event_id=%s", publication.event_id)
            return

        attempt_number = transaction.begin_attempt()
        try:
            await self._event_publisher.publish(event)
        except Exception as failure:
            delay = _retry_delay(attempt_number)
            await transaction.reschedule(delay, RECOVERY_PUBLISH_ERROR)
            due = time.monotonic() + delay.total_seconds()
            self._retry_at = due if self._retry_at is None else min(self._retry_at, due)
            logger.warning(
                "Recovery publication will retry event_id=%s attempt=%d failure_type=%s",
                publication.event_id,
                attempt_number,
                type(failure).__name__,
            )
            return
        await transaction.mark_published()

    async def _wait_for_next_poll(self) -> None:
        """Sleep until woken, until this loop's next retry, or for the safety sweep.

        Rescheduling emits no notification, so the earliest retry scheduled here
        bounds the sleep; retries owned by another process rely on the sweep.
        """
        timeout = self._poll_interval_seconds
        if self._retry_at is not None:
            timeout = min(timeout, max(self._retry_at - time.monotonic(), 0))
        await wait_for_outbox_work(self._stop_requested, self._wake, timeout)


def serialize_recovery_event(publication: RecoveryPublication) -> SerializedRecoveryEvent:
    """Rebuild the exact Notifications contract from immutable protected outbox state."""
    reset_id, expires_at, version, nonce = _parse_public_payload(publication)
    ciphertext = publication.encrypted_payload
    key_id = publication.encryption_key_id
    if ciphertext is None or not 16 <= len(ciphertext) <= 1024:
        raise InvalidRecoveryPublicationError("invalid protected ciphertext")
    if key_id is None or not 1 <= len(key_id) <= 128 or not key_id.isprintable():
        raise InvalidRecoveryPublicationError("invalid recovery key identifier")

    envelope = {
        "version": version,
        "key_id": key_id,
        "nonce": nonce,
        "ciphertext": _base64url(ciphertext),
    }
    body = _event_json(publication, reset_id, expires_at, envelope)
    return SerializedRecoveryEvent(
        event_id=publication.event_id,
        event_type=RECOVERY_EVENT_TYPE,
        occurred_at=publication.created_at,
        body=body,
    )


def _parse_public_payload(
    publication: RecoveryPublication,
) -> tuple[UUID, datetime, int, str]:
    """Validate ordinary JSONB fields before they cross the untrusted event boundary."""
    try:
        reset_id = UUID(_required_string(publication.payload, "reset_id"))
        expires_at = datetime.fromisoformat(_required_string(publication.payload, "expires_at"))
        protected = publication.payload["protected_envelope"]
        if not isinstance(protected, dict):
            raise InvalidRecoveryPublicationError("invalid protected envelope")
        version = protected["version"]
        nonce = _required_string(protected, "nonce")
    except (KeyError, TypeError, ValueError) as failure:
        raise InvalidRecoveryPublicationError("invalid recovery payload") from failure
    if version != RECOVERY_ENVELOPE_VERSION:
        raise InvalidRecoveryPublicationError("unsupported recovery envelope version")
    if expires_at.tzinfo is None or expires_at != publication.expires_at:
        raise InvalidRecoveryPublicationError("recovery expiry fields disagree")
    _decode_base64url(nonce, expected_length=12)
    return reset_id, expires_at, version, nonce


def _event_json(
    publication: RecoveryPublication,
    reset_id: UUID,
    expires_at: datetime,
    protected_envelope: dict[str, object],
) -> bytes:
    """Serialize one compact, value-bounded event envelope for RabbitMQ."""
    event = {
        "id": str(publication.event_id),
        "type": RECOVERY_EVENT_TYPE,
        "occurred_at": _instant(publication.created_at),
        "payload": {
            "user_id": str(publication.user_id),
            "reset_id": str(reset_id),
            "expires_at": _instant(expires_at),
            "protected_envelope": protected_envelope,
        },
    }
    return json.dumps(event, ensure_ascii=True, separators=(",", ":")).encode("utf-8")


def _required_string(values: dict[str, object], name: str) -> str:
    value = values[name]
    if not isinstance(value, str) or not value:
        raise InvalidRecoveryPublicationError(f"invalid {name}")
    return value


def _decode_base64url(value: str, *, expected_length: int) -> bytes:
    """Reject padded, malformed, or noncanonical protected-envelope metadata."""
    if "=" in value:
        raise InvalidRecoveryPublicationError("base64url padding is not allowed")
    try:
        decoded = base64.b64decode(
            value + "=" * (-len(value) % 4),
            altchars=b"-_",
            validate=True,
        )
    except (ValueError, binascii.Error) as failure:
        raise InvalidRecoveryPublicationError("invalid base64url value") from failure
    if len(decoded) != expected_length or _base64url(decoded) != value:
        raise InvalidRecoveryPublicationError("invalid base64url length or encoding")
    return decoded


def _base64url(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode("ascii")


def _instant(value: datetime) -> str:
    if value.tzinfo is None:
        raise InvalidRecoveryPublicationError("event timestamp must be timezone-aware")
    return value.astimezone(UTC).isoformat().replace("+00:00", "Z")


def _retry_delay(attempt_number: int) -> timedelta:
    index = min(max(attempt_number, 1) - 1, len(_RETRY_DELAYS_SECONDS) - 1)
    return timedelta(seconds=_RETRY_DELAYS_SECONDS[index])
