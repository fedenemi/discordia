"""Coordinate one-shot password reset and its account-security consequences.

This application service validates client-held recovery material, applies the shared
password policy, and performs memory-hard hashing before asking persistence to make
the token consumption, password change, version advance, and session revocations one
atomic transition.
"""

import hmac
import logging
from collections.abc import Callable
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Protocol
from uuid import UUID

from app.modules.identity.passwords import require_strong_password

logger = logging.getLogger(__name__)


class InvalidRecoveryLinkError(Exception):
    """Collapse malformed and unusable recovery credentials into one public failure."""


class PasswordConfirmationMismatchError(Exception):
    """Reject differing new-password fields without reflecting either value."""


@dataclass(frozen=True)
class PasswordResetCommand:
    """Carry bounded reset input independently of HTTP and persistence."""

    reset_id: str
    token: str
    new_password: str
    new_password_confirmation: str


class RecoveryTokenLookupKeyDeriver(Protocol):
    """Validate a recovery bearer and derive its database-safe lookup key."""

    def derive(self, presented_token: str) -> bytes | None:
        """Return the lookup key only for a canonical 256-bit bearer."""
        ...


class PasswordHasher(Protocol):
    """Hash an accepted account password without blocking the event loop."""

    async def hash(self, password: str) -> str:
        """Return the encoded password hash stored by Users."""
        ...


@dataclass(frozen=True)
class LockedResetToken:
    """Expose persisted token state so the application decides whether it is usable."""

    lookup_key: bytes
    expires_at: datetime
    consumed_at: datetime | None
    revoked_at: datetime | None


class PasswordResetTransaction(Protocol):
    """Expose database operations without deciding the password-reset workflow."""

    async def find_account_id(
        self,
        *,
        reset_id: UUID,
        token_lookup_key: bytes,
    ) -> UUID | None:
        """Find the candidate account without taking locks out of order."""
        ...

    async def lock_account(self, user_id: UUID) -> bool:
        """Lock an account row for the remainder of this transaction."""
        ...

    async def lock_token(
        self,
        *,
        reset_id: UUID,
        user_id: UUID,
    ) -> LockedResetToken | None:
        """Lock and return a reset row owned by the account."""
        ...

    async def mark_token_consumed(self, reset_id: UUID, consumed_at: datetime) -> None:
        """Persist the token's consumption timestamp."""
        ...

    async def update_password(
        self,
        user_id: UUID,
        password_hash: str,
        updated_at: datetime,
    ) -> None:
        """Persist a password hash and account update timestamp."""
        ...

    async def increment_security_version(self, user_id: UUID) -> None:
        """Advance the persisted account security version once."""
        ...

    async def revoke_unrevoked_sessions(
        self,
        *,
        user_id: UUID,
        revoked_at: datetime,
        reason: str,
    ) -> list[UUID]:
        """Revoke matching session rows and return the rows that changed."""
        ...

    def add_session_revocation_event(
        self,
        *,
        user_id: UUID,
        session_id: UUID,
        revoked_at: datetime,
    ) -> None:
        """Stage one existing-format session-revocation outbox row."""
        ...


class PasswordResetUnitOfWork(Protocol):
    """Own commit or rollback around one password-reset transaction."""

    def transaction(self) -> AbstractAsyncContextManager[PasswordResetTransaction]:
        """Create an isolated transaction for application-level orchestration."""
        ...


class PasswordResetService:
    """Consume one recovery bearer and invalidate every older credential class.

    Confirmation and password policy run before bounded Argon2id hashing, and hashing
    finishes before a database transaction opens. Inside the transaction, account-first
    locking makes concurrent consumption single-winner. Token consumption, password
    replacement, security-version advancement, session revocation, and one durable
    event per changed session commit or roll back together. No replacement login is
    created, and all unusable-link states share one public failure.
    """

    def __init__(
        self,
        *,
        unit_of_work: PasswordResetUnitOfWork,
        token_lookup_key_deriver: RecoveryTokenLookupKeyDeriver,
        password_hasher: PasswordHasher,
        clock: Callable[[], datetime] | None = None,
    ) -> None:
        """Retain only the boundaries needed by the password-reset workflow."""
        self._unit_of_work = unit_of_work
        self._token_lookup_key_deriver = token_lookup_key_deriver
        self._password_hasher = password_hasher
        self._clock = clock or (lambda: datetime.now(UTC))

    async def reset(self, command: PasswordResetCommand) -> None:
        """Consume one valid link and atomically invalidate prior session identity."""
        reset_id = _parse_reset_id(command.reset_id)
        token_lookup_key = self._token_lookup_key_deriver.derive(command.token)
        if reset_id is None or token_lookup_key is None:
            logger.info("Password reset rejected", extra={"reason": "malformed_link"})
            raise InvalidRecoveryLinkError
        if command.new_password != command.new_password_confirmation:
            raise PasswordConfirmationMismatchError
        require_strong_password(command.new_password)

        new_password_hash = await self._password_hasher.hash(command.new_password)
        consumed_at = self._clock()
        async with self._unit_of_work.transaction() as transaction:
            user_id = await transaction.find_account_id(
                reset_id=reset_id,
                token_lookup_key=token_lookup_key,
            )
            if user_id is None or not await transaction.lock_account(user_id):
                logger.info("Password reset rejected", extra={"reason": "unknown_link"})
                raise InvalidRecoveryLinkError

            token = await transaction.lock_token(reset_id=reset_id, user_id=user_id)
            if not _is_usable_token(token, token_lookup_key, consumed_at):
                logger.info(
                    "Password reset rejected",
                    extra={"reason": "unusable_link", "user_id": user_id, "reset_id": reset_id},
                )
                raise InvalidRecoveryLinkError

            await transaction.mark_token_consumed(reset_id, consumed_at)
            await transaction.update_password(user_id, new_password_hash, consumed_at)
            await transaction.increment_security_version(user_id)
            revoked_session_ids = await transaction.revoke_unrevoked_sessions(
                user_id=user_id,
                revoked_at=consumed_at,
                reason="password_reset",
            )
            for session_id in revoked_session_ids:
                transaction.add_session_revocation_event(
                    user_id=user_id,
                    session_id=session_id,
                    revoked_at=consumed_at,
                )
        logger.info("Password reset completed", extra={"user_id": user_id, "reset_id": reset_id})


def _parse_reset_id(presented_reset_id: str) -> UUID | None:
    """Parse the reset UUID without leaking parser detail through public errors."""
    try:
        return UUID(presented_reset_id)
    except (ValueError, AttributeError):
        return None


def _is_usable_token(
    token: LockedResetToken | None,
    presented_lookup_key: bytes,
    used_at: datetime,
) -> bool:
    """Apply token ownership-independent lifecycle rules after locking the row."""
    return (
        token is not None
        and hmac.compare_digest(token.lookup_key, presented_lookup_key)
        and token.consumed_at is None
        and token.revoked_at is None
        and token.expires_at > used_at
    )
