"""Coordinate TOTP enrollment, password-login challenges, and final sessions.

Enrollment does not affect login until a valid authenticator code atomically activates
the configuration with recovery-code digests. Password login stores only a short-lived
first-factor proof. Verification then locks account, challenge, configuration, and any
recovery code in that order so credential consumption and session insertion commit as
one transition.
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
from app.modules.identity.two_factor.security import (
    ProtectedTotpSecret,
    RecoveryCode,
    TotpSecretUnavailableError,
    build_provisioning_uri,
)

logger = logging.getLogger(__name__)

ENROLLMENT_TTL = timedelta(minutes=10)
MAX_CHALLENGE_ATTEMPTS = 5
RECOVERY_CODE_COUNT = 10


class TwoFactorAlreadyEnabledError(Exception):
    """Require explicit password-confirmed disable before replacing active 2FA."""


class TwoFactorSetupUnavailableError(Exception):
    """Reject missing, expired, active, or otherwise unusable pending enrollment."""


class InvalidTwoFactorCodeError(Exception):
    """Reject an authenticator or recovery code without reflecting its value."""


class InvalidTwoFactorChallengeError(Exception):
    """Collapse malformed, expired, consumed, and stale first-factor proofs."""


class TwoFactorAttemptsExceededError(Exception):
    """Require a fresh password login after the persistent challenge limit."""


class InvalidCurrentPasswordError(Exception):
    """Reject 2FA removal when the account password is not current."""


class TwoFactorNotEnabledError(Exception):
    """Reject disabling an account that has no active second factor."""


class TwoFactorUnavailableError(Exception):
    """Fail closed when configured cryptographic material is unavailable."""


@dataclass(frozen=True)
class TwoFactorState:
    """Expose only whether the authenticated account currently requires 2FA."""

    enabled: bool
    confirmed_at: datetime | None


@dataclass(frozen=True)
class StartedTotpEnrollment:
    """Return provisioning material only after its encrypted form commits."""

    provisioning_uri: str
    expires_at: datetime


@dataclass(frozen=True)
class ConfirmedTotpEnrollment:
    """Return newly generated recovery codes exactly once after activation commits."""

    recovery_codes: tuple[str, ...]
    confirmed_at: datetime


@dataclass(frozen=True)
class ManagementAccount:
    """Carry account state used by authenticated 2FA management operations."""

    user_id: UUID
    email: str
    password_hash: str | None
    status: str
    security_version: int
    is_staff: bool


@dataclass(frozen=True)
class TwoFactorConfigurationState:
    """Carry protected TOTP state without exposing an ORM object."""

    user_id: UUID
    protected_secret: ProtectedTotpSecret
    status: str
    pending_expires_at: datetime | None
    confirmed_at: datetime | None
    last_totp_counter: int | None


@dataclass(frozen=True)
class NewPendingConfiguration:
    """Describe one encrypted enrollment ready for upsert."""

    user_id: UUID
    protected_secret: ProtectedTotpSecret
    created_at: datetime
    expires_at: datetime


@dataclass(frozen=True)
class NewRecoveryCode:
    """Describe one recovery-code digest ready for atomic activation."""

    code_id: UUID
    user_id: UUID
    lookup_key: bytes
    created_at: datetime


@dataclass(frozen=True)
class ChallengeState:
    """Carry the locked lifecycle fields of one first-factor proof."""

    challenge_id: UUID
    user_id: UUID
    authenticated_security_version: int
    refresh_token_delivery: str
    failed_attempts: int
    expires_at: datetime
    consumed_at: datetime | None


@dataclass(frozen=True)
class VerifyTwoFactorCommand:
    """Carry exactly one second-factor choice independently of HTTP."""

    challenge: str
    totp_code: str | None
    recovery_code: str | None


@dataclass(frozen=True)
class EstablishedTwoFactorSession:
    """Return a standard session plus the delivery choice bound to its challenge."""

    session: EstablishedSession
    refresh_token_delivery: str


class TotpSecretIssuer(Protocol):
    def issue(self) -> str:
        """Return a new authenticator seed."""
        ...


class TotpSecretProtector(Protocol):
    def seal(self, user_id: UUID, secret: str) -> ProtectedTotpSecret:
        """Encrypt and account-bind a new seed."""
        ...

    def open(self, user_id: UUID, protected: ProtectedTotpSecret) -> str:
        """Recover an account-bound seed or fail closed."""
        ...


class TotpCodeVerifier(Protocol):
    def matching_counter(self, *, secret: str, code: str, verified_at: datetime) -> int | None:
        """Return the matching RFC 6238 counter, if any."""
        ...


class RecoveryCodeIssuer(Protocol):
    def issue(self) -> RecoveryCode:
        """Return a display value and irreversible lookup digest."""
        ...


class LookupKeyDeriver(Protocol):
    def derive(self, presented: str) -> bytes | None:
        """Validate one presented bearer and derive its lookup digest."""
        ...


class PasswordVerifier(Protocol):
    async def verify(self, password: str, encoded_hash: str | None) -> bool:
        """Perform a real or dummy bounded password check."""
        ...


class TwoFactorTransaction(Protocol):
    """Expose the account-first operations valid inside one security transition."""

    async def find_challenge_owner(self, challenge_hash: bytes) -> UUID | None: ...

    async def lock_account(self, user_id: UUID) -> ManagementAccount | None: ...

    async def lock_configuration(self, user_id: UUID) -> TwoFactorConfigurationState | None: ...

    async def lock_challenge(
        self, challenge_hash: bytes, user_id: UUID
    ) -> ChallengeState | None: ...

    async def lock_recovery_code(self, user_id: UUID, code_hash: bytes) -> UUID | None: ...

    async def upsert_pending_configuration(
        self, configuration: NewPendingConfiguration
    ) -> None: ...

    async def activate_configuration(
        self, user_id: UUID, *, counter: int, confirmed_at: datetime
    ) -> None: ...

    async def replace_recovery_codes(
        self, user_id: UUID, codes: tuple[NewRecoveryCode, ...]
    ) -> None: ...

    async def delete_two_factor(self, user_id: UUID) -> None: ...

    async def record_challenge_failure(
        self,
        challenge_id: UUID,
        *,
        failed_attempts: int,
        consumed_at: datetime | None,
    ) -> None: ...

    async def consume_challenge(self, challenge_id: UUID, consumed_at: datetime) -> None: ...

    async def accept_totp_counter(
        self, user_id: UUID, counter: int, accepted_at: datetime
    ) -> None: ...

    async def consume_recovery_code(self, code_id: UUID, consumed_at: datetime) -> None: ...

    def add_session(self, session: NewSession) -> None: ...


class TwoFactorUnitOfWork(Protocol):
    async def get_state(self, user_id: UUID) -> TwoFactorState: ...

    async def get_management_account(self, user_id: UUID) -> ManagementAccount | None: ...

    def transaction(self) -> AbstractAsyncContextManager[TwoFactorTransaction]: ...


class TwoFactorManagementService:
    """Manage pending and active TOTP state for one authenticated account."""

    def __init__(
        self,
        *,
        unit_of_work: TwoFactorUnitOfWork,
        secret_issuer: TotpSecretIssuer,
        secret_protector: TotpSecretProtector,
        totp_verifier: TotpCodeVerifier,
        recovery_code_issuer: RecoveryCodeIssuer,
        password_verifier: PasswordVerifier,
        clock: Callable[[], datetime] | None = None,
    ) -> None:
        self._unit_of_work = unit_of_work
        self._secret_issuer = secret_issuer
        self._secret_protector = secret_protector
        self._totp_verifier = totp_verifier
        self._recovery_code_issuer = recovery_code_issuer
        self._password_verifier = password_verifier
        self._clock = clock or (lambda: datetime.now(UTC))

    async def state(self, user_id: UUID) -> TwoFactorState:
        """Return only authoritative active state; pending setup remains disabled."""
        return await self._unit_of_work.get_state(user_id)

    async def start(self, user_id: UUID) -> StartedTotpEnrollment:
        """Replace a pending setup but never silently replace active 2FA."""
        secret = self._secret_issuer.issue()
        protected = self._secret_protector.seal(user_id, secret)
        created_at = self._clock()
        expires_at = created_at + ENROLLMENT_TTL

        async with self._unit_of_work.transaction() as transaction:
            account = await transaction.lock_account(user_id)
            if account is None or account.status != "active":
                raise TwoFactorSetupUnavailableError
            current = await transaction.lock_configuration(user_id)
            if current is not None and current.status == "active":
                raise TwoFactorAlreadyEnabledError
            await transaction.upsert_pending_configuration(
                NewPendingConfiguration(
                    user_id=user_id,
                    protected_secret=protected,
                    created_at=created_at,
                    expires_at=expires_at,
                )
            )

        logger.info("Two-factor enrollment started", extra={"user_id": user_id})
        return StartedTotpEnrollment(
            provisioning_uri=build_provisioning_uri(
                secret=secret,
                account_email=account.email,
            ),
            expires_at=expires_at,
        )

    async def confirm(self, user_id: UUID, code: str) -> ConfirmedTotpEnrollment:
        """Activate only after TOTP verification and return recovery codes once."""
        confirmed_at = self._clock()
        issued_codes = tuple(self._recovery_code_issuer.issue() for _ in range(RECOVERY_CODE_COUNT))
        new_codes = tuple(
            NewRecoveryCode(
                code_id=uuid4(),
                user_id=user_id,
                lookup_key=issued.lookup_key,
                created_at=confirmed_at,
            )
            for issued in issued_codes
        )

        async with self._unit_of_work.transaction() as transaction:
            account = await transaction.lock_account(user_id)
            configuration = (
                await transaction.lock_configuration(user_id) if account is not None else None
            )
            if not _pending_configuration_is_usable(configuration, confirmed_at):
                raise TwoFactorSetupUnavailableError
            counter = self._verified_counter(configuration, code, confirmed_at)
            if counter is None:
                logger.info("Two-factor enrollment code rejected", extra={"user_id": user_id})
                raise InvalidTwoFactorCodeError
            await transaction.activate_configuration(
                user_id,
                counter=counter,
                confirmed_at=confirmed_at,
            )
            await transaction.replace_recovery_codes(user_id, new_codes)

        logger.info("Two-factor authentication enabled", extra={"user_id": user_id})
        return ConfirmedTotpEnrollment(
            recovery_codes=tuple(issued.client_value for issued in issued_codes),
            confirmed_at=confirmed_at,
        )

    async def disable(self, user_id: UUID, password: str) -> None:
        """Delete 2FA state only after an unchanged current-password proof."""
        candidate = await self._unit_of_work.get_management_account(user_id)
        password_hash = candidate.password_hash if candidate is not None else None
        password_matches = await self._password_verifier.verify(password, password_hash)
        if candidate is None or not password_matches:
            logger.info("Two-factor disable rejected", extra={"user_id": user_id})
            raise InvalidCurrentPasswordError

        async with self._unit_of_work.transaction() as transaction:
            account = await transaction.lock_account(user_id)
            configuration = (
                await transaction.lock_configuration(user_id) if account is not None else None
            )
            if not _same_password_account(candidate, account):
                raise InvalidCurrentPasswordError
            if configuration is None or configuration.status != "active":
                raise TwoFactorNotEnabledError
            await transaction.delete_two_factor(user_id)
        logger.info("Two-factor authentication disabled", extra={"user_id": user_id})

    def _verified_counter(
        self,
        configuration: TwoFactorConfigurationState,
        code: str,
        verified_at: datetime,
    ) -> int | None:
        try:
            secret = self._secret_protector.open(
                configuration.user_id,
                configuration.protected_secret,
            )
        except TotpSecretUnavailableError:
            raise TwoFactorUnavailableError from None
        return self._totp_verifier.matching_counter(
            secret=secret,
            code=code,
            verified_at=verified_at,
        )


class TwoFactorVerificationService:
    """Consume one password challenge and establish a normal session exactly once."""

    def __init__(
        self,
        *,
        unit_of_work: TwoFactorUnitOfWork,
        challenge_deriver: LookupKeyDeriver,
        recovery_code_deriver: LookupKeyDeriver,
        secret_protector: TotpSecretProtector,
        totp_verifier: TotpCodeVerifier,
        refresh_credential_issuer: RefreshCredentialIssuer,
        access_token_issuer: AccessTokenIssuer,
        session_ttl_seconds: int,
        clock: Callable[[], datetime] | None = None,
    ) -> None:
        self._unit_of_work = unit_of_work
        self._challenge_deriver = challenge_deriver
        self._recovery_code_deriver = recovery_code_deriver
        self._secret_protector = secret_protector
        self._totp_verifier = totp_verifier
        self._refresh_credential_issuer = refresh_credential_issuer
        self._access_token_issuer = access_token_issuer
        self._session_ttl = timedelta(seconds=session_ttl_seconds)
        self._clock = clock or (lambda: datetime.now(UTC))

    async def establish(self, command: VerifyTwoFactorCommand) -> EstablishedTwoFactorSession:
        """Commit challenge/factor consumption together with the standard session."""
        challenge_hash = self._challenge_deriver.derive(command.challenge)
        if challenge_hash is None:
            raise InvalidTwoFactorChallengeError
        recovery_hash = (
            self._recovery_code_deriver.derive(command.recovery_code)
            if command.recovery_code is not None
            else None
        )
        attempted_at = self._clock()
        failure: Exception | None = None
        established: EstablishedTwoFactorSession | None = None

        async with self._unit_of_work.transaction() as transaction:
            account, challenge, configuration = await self._lock_login_state(
                transaction, challenge_hash, attempted_at
            )
            accepted_counter, recovery_code_id = await self._verify_factor(
                transaction,
                configuration,
                command,
                recovery_hash,
                attempted_at,
            )
            if accepted_counter is None and recovery_code_id is None:
                failure = await self._record_failure(transaction, challenge, attempted_at)
            else:
                await transaction.consume_challenge(challenge.challenge_id, attempted_at)
                if accepted_counter is not None:
                    await transaction.accept_totp_counter(
                        account.user_id,
                        accepted_counter,
                        attempted_at,
                    )
                else:
                    await transaction.consume_recovery_code(recovery_code_id, attempted_at)
                established = EstablishedTwoFactorSession(
                    session=self._stage_session(transaction, account, attempted_at),
                    refresh_token_delivery=challenge.refresh_token_delivery,
                )

        if failure is not None:
            raise failure
        if established is None:
            raise RuntimeError("two-factor verification completed without an outcome")
        logger.info("Two-factor login succeeded", extra=_session_fields(established.session))
        return established

    async def _lock_login_state(
        self,
        transaction: TwoFactorTransaction,
        challenge_hash: bytes,
        attempted_at: datetime,
    ) -> tuple[ManagementAccount, ChallengeState, TwoFactorConfigurationState]:
        """Take account-first locks and reject every unusable challenge lifecycle."""
        user_id = await transaction.find_challenge_owner(challenge_hash)
        account = await transaction.lock_account(user_id) if user_id is not None else None
        challenge = (
            await transaction.lock_challenge(challenge_hash, user_id)
            if account is not None and user_id is not None
            else None
        )
        configuration = (
            await transaction.lock_configuration(user_id)
            if challenge is not None and user_id is not None
            else None
        )
        if (
            account is None
            or challenge is None
            or configuration is None
            or account.status != "active"
            or account.security_version != challenge.authenticated_security_version
            or not _challenge_is_usable(challenge, configuration, attempted_at)
        ):
            logger.info(
                "Two-factor login rejected",
                extra={"reason": "invalid_challenge", "user_id": user_id},
            )
            raise InvalidTwoFactorChallengeError
        return account, challenge, configuration

    async def _verify_factor(
        self,
        transaction: TwoFactorTransaction,
        configuration: TwoFactorConfigurationState,
        command: VerifyTwoFactorCommand,
        recovery_hash: bytes | None,
        attempted_at: datetime,
    ) -> tuple[int | None, UUID | None]:
        if command.totp_code is not None:
            counter = self._matching_counter(configuration, command.totp_code, attempted_at)
            if (
                counter is None
                or configuration.last_totp_counter is None
                or counter <= configuration.last_totp_counter
            ):
                return None, None
            return counter, None
        if recovery_hash is None:
            return None, None
        code_id = await transaction.lock_recovery_code(configuration.user_id, recovery_hash)
        return None, code_id

    async def _record_failure(
        self,
        transaction: TwoFactorTransaction,
        challenge: ChallengeState,
        attempted_at: datetime,
    ) -> Exception:
        failed_attempts = challenge.failed_attempts + 1
        exhausted = failed_attempts >= MAX_CHALLENGE_ATTEMPTS
        await transaction.record_challenge_failure(
            challenge.challenge_id,
            failed_attempts=failed_attempts,
            consumed_at=attempted_at if exhausted else None,
        )
        logger.info(
            "Two-factor login rejected",
            extra={
                "reason": "attempts_exceeded" if exhausted else "wrong_code",
                "user_id": challenge.user_id,
                "failed_attempts": failed_attempts,
            },
        )
        return TwoFactorAttemptsExceededError() if exhausted else InvalidTwoFactorCodeError()

    def _matching_counter(
        self,
        configuration: TwoFactorConfigurationState,
        code: str,
        attempted_at: datetime,
    ) -> int | None:
        try:
            secret = self._secret_protector.open(
                configuration.user_id,
                configuration.protected_secret,
            )
        except TotpSecretUnavailableError:
            raise TwoFactorUnavailableError from None
        return self._totp_verifier.matching_counter(
            secret=secret,
            code=code,
            verified_at=attempted_at,
        )

    def _stage_session(
        self,
        transaction: TwoFactorTransaction,
        account: ManagementAccount,
        created_at: datetime,
    ) -> EstablishedSession:
        session_id = uuid4()
        refresh_credential = self._refresh_credential_issuer.issue()
        expires_at = created_at + self._session_ttl
        transaction.add_session(
            NewSession(
                session_id=session_id,
                user_id=account.user_id,
                refresh_token_hash=refresh_credential.lookup_key,
                created_at=created_at,
                expires_at=expires_at,
            )
        )
        access_token, access_expires_at = self._access_token_issuer.issue(
            user_id=account.user_id,
            session_id=session_id,
            security_version=account.security_version,
            issued_at=created_at,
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


def _session_fields(session: EstablishedSession) -> dict[str, object]:
    """Name a new session in the log by identifiers only, never by its credentials."""
    return {"user_id": session.user_id, "session_id": session.session_id}


def _pending_configuration_is_usable(
    configuration: TwoFactorConfigurationState | None,
    checked_at: datetime,
) -> bool:
    return bool(
        configuration is not None
        and configuration.status == "pending"
        and configuration.pending_expires_at is not None
        and configuration.pending_expires_at > checked_at
    )


def _challenge_is_usable(
    challenge: ChallengeState | None,
    configuration: TwoFactorConfigurationState | None,
    checked_at: datetime,
) -> bool:
    return bool(
        challenge is not None
        and challenge.consumed_at is None
        and challenge.expires_at > checked_at
        and challenge.failed_attempts < MAX_CHALLENGE_ATTEMPTS
        and configuration is not None
        and configuration.status == "active"
    )


def _same_password_account(
    snapshot: ManagementAccount,
    current: ManagementAccount | None,
) -> bool:
    return bool(
        current is not None
        and current.status == "active"
        and current.password_hash == snapshot.password_hash
        and current.security_version == snapshot.security_version
    )
