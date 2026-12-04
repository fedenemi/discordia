"""Coordinate enumeration-resistant password-recovery request acceptance.

This application slice validates and normalizes the public email input, serializes
issuance per account, suppresses repeated work, and prepares a single reset token plus
protected outbox intent in one transaction. RabbitMQ publication and token consumption
remain separate use cases; neither is performed while accepting a request.
"""

import logging
from collections.abc import Callable
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Protocol
from uuid import UUID, uuid4

from email_validator import EmailNotValidError, validate_email

logger = logging.getLogger(__name__)

RECOVERY_EVENT_TYPE = "users.password_recovery_requested.v1"
RECOVERY_ENVELOPE_VERSION = 1
RECOVERY_TOKEN_TTL = timedelta(hours=1)
RECOVERY_THROTTLE_WINDOW = timedelta(seconds=60)


class InvalidRecoveryEmailError(Exception):
    """Reject malformed request input without disclosing validator internals."""


@dataclass(frozen=True)
class RecoveryRequestCommand:
    """Carry bounded public request input independently of HTTP."""

    email: str


@dataclass(frozen=True)
class RecoveryAccount:
    """Expose only account state needed to decide whether recovery work is eligible."""

    user_id: UUID
    email: str
    status: str


@dataclass(frozen=True)
class RecoveryCredential:
    """Pair a one-shot bearer value with the only representation permitted in storage."""

    client_value: str
    lookup_key: bytes


@dataclass(frozen=True)
class RecoveryEnvelopeCommand:
    """Bind protected email content to immutable recovery event metadata."""

    event_id: UUID
    user_id: UUID
    reset_id: UUID
    expires_at: datetime
    recipient_email: str
    reset_token: str


@dataclass(frozen=True)
class ProtectedRecoveryEnvelope:
    """Carry ciphertext and public metadata without retaining its plaintext inputs."""

    version: int
    key_id: str
    nonce: str
    ciphertext: bytes


@dataclass(frozen=True)
class NewRecoveryRequest:
    """Describe reset-token and outbox rows that must commit atomically."""

    reset_id: UUID
    event_id: UUID
    user_id: UUID
    token_hash: bytes
    created_at: datetime
    expires_at: datetime
    envelope: ProtectedRecoveryEnvelope


class RecoveryCredentialIssuer(Protocol):
    """Issue 256-bit recovery bearers while exposing only their lookup hash to storage."""

    def issue(self) -> RecoveryCredential:
        """Return one canonical bearer and its SHA-256 lookup key."""
        ...


class RecoveryEnvelopeSealer(Protocol):
    """Protect recipient and bearer content for the Notifications consumer contract."""

    def seal(self, command: RecoveryEnvelopeCommand) -> ProtectedRecoveryEnvelope:
        """Authenticate and encrypt one immutable recovery delivery request."""
        ...


class RecoveryTransaction(Protocol):
    """Expose the ordered database operations owned by one recovery request."""

    async def lock_account(self, email: str) -> RecoveryAccount | None:
        """Lock and return the matching account so security changes cannot race issuance."""
        ...

    async def latest_request_at(self, user_id: UUID) -> datetime | None:
        """Return the newest reset-token creation time for account-scoped throttling."""
        ...

    async def revoke_outstanding(self, user_id: UUID, revoked_at: datetime) -> None:
        """Revoke an unconsumed predecessor and cancel its unpublished email work."""
        ...

    def add(self, recovery_request: NewRecoveryRequest) -> None:
        """Stage the token hash and protected outbox row in this transaction."""
        ...


class RecoveryUnitOfWork(Protocol):
    """Own commit or rollback around locked recovery-request state."""

    def transaction(self) -> AbstractAsyncContextManager[RecoveryTransaction]:
        """Create an isolated recovery transaction."""
        ...


class RecoveryRequestService:
    """Accept recovery requests without revealing account or throttle state.

    Every syntactically valid email receives the same public result. For an eligible
    account, the service evaluates the fixed per-account throttle while holding the
    account lock, creates a one-hour bearer, seals recipient and bearer for
    Notifications, and replaces prior outstanding work atomically. It performs no
    broker or SMTP I/O; acceptance means durable intent, not email delivery.
    """

    def __init__(
        self,
        *,
        unit_of_work: RecoveryUnitOfWork,
        credential_issuer: RecoveryCredentialIssuer,
        envelope_sealer: RecoveryEnvelopeSealer,
        clock: Callable[[], datetime] | None = None,
    ) -> None:
        """Retain the three capabilities required by the issuance business rules."""
        self._unit_of_work = unit_of_work
        self._credential_issuer = credential_issuer
        self._envelope_sealer = envelope_sealer
        self._clock = clock or (lambda: datetime.now(UTC))

    async def request(self, command: RecoveryRequestCommand) -> None:
        """Create eligible work while making every valid request externally identical.

        The three outcomes differ only in the log, which never contains the submitted
        email: an unknown address is logged without any identifier, and a known
        account only by its user ID. ``event_id`` ties an accepted request to the
        later background publication of its recovery event.
        """
        normalized_email = _normalize_and_validate_email(command.email)
        requested_at = self._clock()
        async with self._unit_of_work.transaction() as transaction:
            account = await transaction.lock_account(normalized_email)
            if account is None or account.status != "active":
                logger.info(
                    "Password recovery request ignored",
                    extra={"reason": "no_active_account"},
                )
                return
            latest_request_at = await transaction.latest_request_at(account.user_id)
            if _is_throttled(latest_request_at, requested_at):
                logger.info(
                    "Password recovery request ignored",
                    extra={"reason": "throttled", "user_id": account.user_id},
                )
                return
            recovery_request = self._prepare_request(account, requested_at)
            await transaction.revoke_outstanding(account.user_id, requested_at)
            transaction.add(recovery_request)
        logger.info(
            "Password recovery requested",
            extra={
                "user_id": recovery_request.user_id,
                "reset_id": recovery_request.reset_id,
                "event_id": recovery_request.event_id,
            },
        )

    def _prepare_request(
        self,
        account: RecoveryAccount,
        requested_at: datetime,
    ) -> NewRecoveryRequest:
        """Create one bearer and bind its protected delivery to stable identifiers."""
        reset_id = uuid4()
        event_id = uuid4()
        expires_at = requested_at + RECOVERY_TOKEN_TTL
        credential = self._credential_issuer.issue()
        envelope = self._envelope_sealer.seal(
            RecoveryEnvelopeCommand(
                event_id=event_id,
                user_id=account.user_id,
                reset_id=reset_id,
                expires_at=expires_at,
                recipient_email=account.email,
                reset_token=credential.client_value,
            )
        )
        return NewRecoveryRequest(
            reset_id=reset_id,
            event_id=event_id,
            user_id=account.user_id,
            token_hash=credential.lookup_key,
            created_at=requested_at,
            expires_at=expires_at,
            envelope=envelope,
        )


def _normalize_and_validate_email(email: str) -> str:
    """Normalize like registration and reject invalid syntax without network checks."""
    normalized = email.strip().lower()
    try:
        validate_email(normalized, check_deliverability=False)
    except EmailNotValidError:
        raise InvalidRecoveryEmailError from None
    return normalized


def _is_throttled(latest_request_at: datetime | None, requested_at: datetime) -> bool:
    """Suppress account work until the full fixed window has elapsed."""
    return (
        latest_request_at is not None
        and requested_at - latest_request_at < RECOVERY_THROTTLE_WINDOW
    )
