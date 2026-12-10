"""Define device-bound PIN enrollment and authentication policy.

The device credential supplies high-entropy possession while the numeric PIN supplies
short local knowledge. Their bound value is protected with Argon2id, so a Users
database disclosure alone does not make a six-digit PIN an offline-verifiable secret.
Successful PIN authentication establishes the same session type as password login.
"""

import logging
from collections.abc import Callable
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Protocol
from uuid import UUID, uuid4

from app.modules.identity.sessions.login import (
    AccessTokenIssuer,
    EstablishedSession,
    NewSession,
    RefreshCredentialIssuer,
)

logger = logging.getLogger(__name__)

MAX_FAILED_ATTEMPTS = 5
LOCK_DURATION = timedelta(minutes=15)


class InvalidPinCredentialsError(Exception):
    """Hide which credential, PIN, or account condition rejected authentication."""


class PinTemporarilyLockedError(Exception):
    """Require full authentication until this device credential's lock expires."""

    def __init__(self, retry_at: datetime) -> None:
        self.retry_at = retry_at


class PinEnrollmentUnavailableError(Exception):
    """Reject enrollment when the authenticated account is no longer active."""


@dataclass(frozen=True)
class DeviceCredential:
    """Pair the device-visible secret with its database-safe lookup key."""

    client_value: str
    lookup_key: bytes


@dataclass(frozen=True)
class PinAccountState:
    """Carry current account state needed by PIN enrollment and authentication."""

    user_id: UUID
    status: str
    security_version: int
    is_staff: bool


@dataclass(frozen=True)
class PinCredentialCandidate:
    """Carry detached device credential state around the Argon2 operation."""

    credential_id: UUID
    user_id: UUID
    credential_hash: bytes
    pin_hash: str
    enrolled_security_version: int
    failed_attempts: int
    locked_until: datetime | None


@dataclass(frozen=True)
class NewPinCredential:
    """Describe one credential ready for atomic enrollment."""

    credential_id: UUID
    user_id: UUID
    credential_hash: bytes
    pin_hash: str
    enrolled_security_version: int
    created_at: datetime


@dataclass(frozen=True)
class EnrolledPinCredential:
    """Return the device secret once after its hashed representation commits."""

    device_credential: str
    created_at: datetime


@dataclass(frozen=True)
class EnrollPinCommand:
    """Carry authenticated enrollment input independently of HTTP."""

    user_id: UUID
    pin: str


@dataclass(frozen=True)
class AuthenticateWithPinCommand:
    """Carry the two factors needed to authenticate one installation."""

    device_credential: str
    pin: str


class SecretProcessor(Protocol):
    """Expose bounded Argon2 hashing and verification."""

    async def hash(self, secret: str) -> str:
        """Return a memory-hard encoded hash."""
        ...

    async def verify(self, secret: str, encoded_hash: str | None) -> bool:
        """Perform real or dummy verification without blocking the event loop."""
        ...


class DeviceCredentialIssuer(Protocol):
    """Issue a high-entropy device secret and non-secret lookup key."""

    def issue(self) -> DeviceCredential:
        """Return the one-time client value and its lookup key."""
        ...


class DeviceCredentialLookupKeyDeriver(Protocol):
    """Validate and derive lookup keys for presented device credentials."""

    def derive(self, presented_credential: str) -> bytes | None:
        """Return a lookup key only for canonical credentials."""
        ...


class PinSecretBinder(Protocol):
    """Bind possession and knowledge factors before memory-hard processing."""

    def bind(self, device_credential: str, pin: str) -> str:
        """Return an unambiguous in-memory verifier input."""
        ...


class PinTransaction(Protocol):
    """Restrict operations available inside one account-first transaction."""

    async def lock_active_account(self, user_id: UUID) -> PinAccountState | None:
        """Lock and return an active account."""
        ...

    async def lock_credential(
        self, credential_id: UUID, user_id: UUID
    ) -> PinCredentialCandidate | None:
        """Lock one credential after its owning account."""
        ...

    def add_credential(self, credential: NewPinCredential) -> None:
        """Stage a new device credential."""
        ...

    def record_failed_attempt(
        self,
        credential_id: UUID,
        failed_attempts: int,
        locked_until: datetime | None,
        changed_at: datetime,
    ) -> None:
        """Persist serialized failure and lock state."""
        ...

    def reset_failed_attempts(self, credential_id: UUID, changed_at: datetime) -> None:
        """Clear prior failure and lock state after successful authentication."""
        ...

    def add_session(self, new_session: NewSession) -> None:
        """Stage the standard login session created by a valid PIN."""
        ...


class PinUnitOfWork(Protocol):
    """Separate credential lookup from the locked write transaction."""

    async def find_credential(self, lookup_key: bytes) -> PinCredentialCandidate | None:
        """Return a detached candidate without retaining a connection."""
        ...

    def transaction(self) -> AbstractAsyncContextManager[PinTransaction]:
        """Own commit or rollback around PIN state changes."""
        ...


class PinEnrollmentService:
    """Enroll one installation only while its authenticated account remains active."""

    def __init__(
        self,
        *,
        unit_of_work: PinUnitOfWork,
        secret_processor: SecretProcessor,
        device_credential_issuer: DeviceCredentialIssuer,
        secret_binder: PinSecretBinder,
        clock: Callable[[], datetime] | None = None,
    ) -> None:
        self._unit_of_work = unit_of_work
        self._secret_processor = secret_processor
        self._device_credential_issuer = device_credential_issuer
        self._secret_binder = secret_binder
        self._clock = clock or (lambda: datetime.now(UTC))

    async def enroll(self, command: EnrollPinCommand) -> EnrolledPinCredential:
        """Return a device secret only after its bound PIN hash commits."""
        credential = self._device_credential_issuer.issue()
        pin_hash = await self._secret_processor.hash(
            self._secret_binder.bind(credential.client_value, command.pin)
        )
        created_at = self._clock()

        async with self._unit_of_work.transaction() as transaction:
            account = await transaction.lock_active_account(command.user_id)
            if account is None:
                raise PinEnrollmentUnavailableError
            transaction.add_credential(
                NewPinCredential(
                    credential_id=uuid4(),
                    user_id=account.user_id,
                    credential_hash=credential.lookup_key,
                    pin_hash=pin_hash,
                    enrolled_security_version=account.security_version,
                    created_at=created_at,
                )
            )

        logger.info("Device PIN enrolled", extra={"user_id": command.user_id})
        return EnrolledPinCredential(
            device_credential=credential.client_value,
            created_at=created_at,
        )


class PinAuthenticationService:
    """Authenticate one device and update lockout state atomically with its session."""

    def __init__(
        self,
        *,
        unit_of_work: PinUnitOfWork,
        secret_processor: SecretProcessor,
        lookup_key_deriver: DeviceCredentialLookupKeyDeriver,
        secret_binder: PinSecretBinder,
        refresh_credential_issuer: RefreshCredentialIssuer,
        access_token_issuer: AccessTokenIssuer,
        session_ttl_seconds: int,
        clock: Callable[[], datetime] | None = None,
    ) -> None:
        self._unit_of_work = unit_of_work
        self._secret_processor = secret_processor
        self._lookup_key_deriver = lookup_key_deriver
        self._secret_binder = secret_binder
        self._refresh_credential_issuer = refresh_credential_issuer
        self._access_token_issuer = access_token_issuer
        self._session_ttl = timedelta(seconds=session_ttl_seconds)
        self._clock = clock or (lambda: datetime.now(UTC))

    async def establish(self, command: AuthenticateWithPinCommand) -> EstablishedSession:
        """Create a normal session or commit one generic failure/temporary lock result."""
        candidate = await self._find_candidate(command.device_credential)
        bound_secret = self._secret_binder.bind(command.device_credential, command.pin)
        pin_matches = await self._secret_processor.verify(
            bound_secret,
            candidate.pin_hash if candidate is not None else None,
        )
        if candidate is None:
            logger.info("PIN login rejected", extra={"reason": "unknown_credential"})
            raise InvalidPinCredentialsError

        attempted_at = self._clock()
        established_session: EstablishedSession | None = None
        locked_until: datetime | None = None

        async with self._unit_of_work.transaction() as transaction:
            account = await transaction.lock_active_account(candidate.user_id)
            current = (
                await transaction.lock_credential(candidate.credential_id, candidate.user_id)
                if account is not None
                else None
            )
            if not _candidate_is_current(candidate, current, account):
                raise InvalidPinCredentialsError

            if current.locked_until is not None and current.locked_until > attempted_at:
                locked_until = current.locked_until
            elif pin_matches:
                transaction.reset_failed_attempts(current.credential_id, attempted_at)
                established_session = self._stage_session(transaction, account, attempted_at)
            else:
                failed_attempts = (
                    1 if current.locked_until is not None else current.failed_attempts + 1
                )
                if failed_attempts >= MAX_FAILED_ATTEMPTS:
                    locked_until = attempted_at + LOCK_DURATION
                transaction.record_failed_attempt(
                    current.credential_id,
                    failed_attempts,
                    locked_until,
                    attempted_at,
                )

        _log_committed_outcome(candidate.user_id, established_session, locked_until)
        if locked_until is not None:
            raise PinTemporarilyLockedError(locked_until)
        if established_session is None:
            raise InvalidPinCredentialsError
        return established_session

    async def _find_candidate(self, presented_credential: str) -> PinCredentialCandidate | None:
        lookup_key = self._lookup_key_deriver.derive(presented_credential)
        if lookup_key is None:
            return None
        return await self._unit_of_work.find_credential(lookup_key)

    def _stage_session(
        self,
        transaction: PinTransaction,
        account: PinAccountState,
        started_at: datetime,
    ) -> EstablishedSession:
        session_id = uuid4()
        expires_at = started_at + self._session_ttl
        refresh_credential = self._refresh_credential_issuer.issue()
        transaction.add_session(
            NewSession(
                session_id=session_id,
                user_id=account.user_id,
                refresh_token_hash=refresh_credential.lookup_key,
                created_at=started_at,
                expires_at=expires_at,
            )
        )
        access_token, access_expires_at = self._access_token_issuer.issue(
            user_id=account.user_id,
            session_id=session_id,
            security_version=account.security_version,
            issued_at=started_at,
        )
        return EstablishedSession(
            access_token=access_token,
            access_token_expires_at=access_expires_at,
            refresh_token=refresh_credential.client_value,
            session_id=session_id,
            session_expires_at=expires_at,
            user_id=account.user_id,
            is_staff=account.is_staff,
        )


def _log_committed_outcome(
    user_id: UUID,
    established_session: EstablishedSession | None,
    locked_until: datetime | None,
) -> None:
    """Log the PIN attempt that just committed, by identifiers and outcome only.

    Neither the PIN nor the device credential is logged: the credential is a bearer
    secret, and together with the PIN it is everything needed to sign in.
    """
    if established_session is not None:
        logger.info(
            "PIN login succeeded",
            extra={"user_id": user_id, "session_id": established_session.session_id},
        )
        return
    logger.info(
        "PIN login rejected",
        extra={
            "reason": "credential_locked" if locked_until is not None else "wrong_pin",
            "user_id": user_id,
        },
    )


def _candidate_is_current(
    snapshot: PinCredentialCandidate,
    current: PinCredentialCandidate | None,
    account: PinAccountState | None,
) -> bool:
    """Reject credential replacement, account changes, and old security versions."""
    return bool(
        current is not None
        and account is not None
        and current.credential_hash == snapshot.credential_hash
        and current.pin_hash == snapshot.pin_hash
        and current.enrolled_security_version == snapshot.enrolled_security_version
        and account.security_version == current.enrolled_security_version
    )
