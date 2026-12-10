"""Define the application-level workflow for logging a user in.

``LoginService`` decides the order of the operation: load an authentication
snapshot, verify the password, lock and recheck the user, then create either a
persistent login session or a digest-only first-factor challenge when 2FA is active.
A wrong password for an existing account is counted on that account, and repeated
failures lock password login for a while; Gateway's per-IP limit cannot do this
because one attacker can spread guesses for a single account over many addresses.
The protocols in this module describe the database and cryptographic capabilities
that workflow needs without choosing SQLAlchemy, Argon2, or JWT implementations.
Concrete implementations are assembled in ``app.core.factory``.
"""

from collections.abc import Callable
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Protocol
from uuid import UUID, uuid4

# The same bound as the device PIN lockout, so the two limits are easy to remember.
# The database check on ``users.password_failed_attempts`` enforces the same maximum.
MAX_FAILED_PASSWORD_ATTEMPTS = 5
PASSWORD_LOCK_DURATION = timedelta(minutes=15)


class InvalidCredentialsError(Exception):
    """Hide whether an email, password, account state, or temporary lock rejected login."""


@dataclass(frozen=True)
class AuthenticationCandidate:
    """Carry detached security state for the post-hash race check."""

    user_id: UUID
    password_hash: str | None
    status: str
    security_version: int
    is_staff: bool
    two_factor_enabled: bool = False
    password_failed_attempts: int = 0
    password_locked_until: datetime | None = None


@dataclass(frozen=True)
class NewSession:
    """Represent a pending session without exposing an ORM model to application code."""

    session_id: UUID
    user_id: UUID
    refresh_token_hash: bytes
    created_at: datetime
    expires_at: datetime


@dataclass(frozen=True)
class RefreshCredential:
    """Pair the client-visible bearer value with its database-safe lookup key."""

    client_value: str
    lookup_key: bytes


@dataclass(frozen=True)
class OpaqueCredential:
    """Pair a client-held random bearer with the digest permitted in persistence."""

    client_value: str
    lookup_key: bytes


@dataclass(frozen=True)
class EstablishedSession:
    """Carry committed session identity and credentials without choosing HTTP delivery."""

    access_token: str
    access_token_expires_at: datetime
    refresh_token: str
    session_id: UUID
    session_expires_at: datetime
    user_id: UUID
    is_staff: bool


@dataclass(frozen=True)
class PendingTwoFactorChallenge:
    """Return the first-factor proof without creating session credentials."""

    challenge: str
    expires_at: datetime


@dataclass(frozen=True)
class NewTwoFactorChallenge:
    """Describe a digest-only challenge ready for atomic persistence."""

    challenge_id: UUID
    user_id: UUID
    challenge_hash: bytes
    authenticated_security_version: int
    refresh_token_delivery: str
    created_at: datetime
    expires_at: datetime


@dataclass(frozen=True)
class LoginCommand:
    """Keep untrusted credentials transport-neutral so normalization remains a use-case rule."""

    email: str
    password: str
    refresh_token_delivery: str = "body"


class LoginTransaction(Protocol):
    """Limit application access to operations valid inside the atomic write scope."""

    async def lock_authentication_candidate(self, user_id: UUID) -> AuthenticationCandidate | None:
        """Hold account security state stable until session insertion commits or rolls back."""
        ...

    def add_session(self, new_session: NewSession) -> None:
        """Stage insertion without giving the application direct commit control."""
        ...

    def add_two_factor_challenge(self, challenge: NewTwoFactorChallenge) -> None:
        """Stage a first-factor proof instead of a login session."""
        ...

    async def record_failed_password_attempt(
        self,
        user_id: UUID,
        failed_attempts: int,
        locked_until: datetime | None,
    ) -> None:
        """Store the new failure count, and the lock deadline when the limit is reached."""
        ...

    async def reset_failed_password_attempts(self, user_id: UUID) -> None:
        """Clear the failure count and any expired lock after a correct password."""
        ...


class LoginUnitOfWork(Protocol):
    """Separate a disposable snapshot read from the later locked write transaction."""

    async def find_authentication_candidate(self, email: str) -> AuthenticationCandidate | None:
        """Release persistence resources before returning the fields needed for hashing."""
        ...

    def transaction(self) -> AbstractAsyncContextManager[LoginTransaction]:
        """Own commit or rollback around the locked recheck and insertion."""
        ...


class PasswordVerifier(Protocol):
    """Hide expensive hash execution while guaranteeing an awaitable, non-blocking call."""

    async def verify(self, password: str, encoded_hash: str | None) -> bool:
        """Use a dummy hash when no stored hash exists and never reveal that distinction."""
        ...


class RefreshCredentialIssuer(Protocol):
    """Issue a client bearer credential and its database-safe lookup key."""

    def issue(self) -> RefreshCredential:
        """Return the client value alongside only the lookup key permitted in storage."""
        ...


class LoginChallengeIssuer(Protocol):
    """Issue a high-entropy challenge while keeping only a database-safe digest."""

    def issue(self) -> OpaqueCredential:
        """Return the one-time client bearer and its lookup key."""
        ...


class AccessTokenIssuer(Protocol):
    """Hide signing-key custody and JWT implementation from the login use case."""

    def issue(
        self,
        *,
        user_id: UUID,
        session_id: UUID,
        security_version: int,
        issued_at: datetime,
        expires_no_later_than: datetime | None = None,
    ) -> tuple[str, datetime]:
        """Bind immutable identity to an expiry optionally capped by its session."""
        ...


class LoginService:
    """Enforce resource-safe and race-safe ordering for one login attempt.

    The first account snapshot is detached before Argon2id starts, so deliberately
    expensive password work holds neither a pooled connection nor a row lock. A fresh
    transaction then locks and rechecks password hash, status, security version, and
    active 2FA state. Suspension or credential changes that raced with verification
    therefore cannot create a session from stale state. The transaction commits either
    a session or a challenge, never both, and every rejected credential/account state
    uses one public failure.

    The same locked row carries the per-account lockout. Each wrong password for an
    existing account commits one more failure; the fifth sets a 15-minute lock during
    which even the correct password is rejected. Because the row lock serializes
    attempts, parallel guesses cannot each read the same old count and slip past the
    limit. A correct password outside a lock clears the count. The failure must be
    committed before the generic error is raised: raising inside the transaction
    would roll the count back and the limit would never be reached.

    What this deliberately does not provide:

    - A locked account answers with the same ``InvalidCredentialsError`` after the
      same Argon2id work, so the response does not reveal that the account exists or
      is locked. The price is that the owner is not told to wait.
    - Anyone who knows an email can keep its password login locked. Password reset
      clears the lock, and Google or device PIN sign-in are not affected.
    - A wrong password for a known account commits a small write that an unknown
      email does not. Argon2id dominates the response time, but this is not a
      constant-time guarantee.
    """

    def __init__(
        self,
        *,
        unit_of_work: LoginUnitOfWork,
        password_verifier: PasswordVerifier,
        refresh_credential_issuer: RefreshCredentialIssuer,
        access_token_issuer: AccessTokenIssuer,
        session_ttl_seconds: int,
        challenge_issuer: LoginChallengeIssuer | None = None,
        challenge_ttl_seconds: int = 300,
        clock: Callable[[], datetime] | None = None,
    ) -> None:
        """Accept narrow ports so login policy remains independent and directly testable."""
        self._unit_of_work = unit_of_work
        self._password_verifier = password_verifier
        self._refresh_credential_issuer = refresh_credential_issuer
        self._access_token_issuer = access_token_issuer
        self._session_ttl = timedelta(seconds=session_ttl_seconds)
        self._challenge_issuer = challenge_issuer
        self._challenge_ttl = timedelta(seconds=challenge_ttl_seconds)
        self._clock = clock or (lambda: datetime.now(UTC))

    async def establish(
        self,
        command: LoginCommand,
    ) -> EstablishedSession | PendingTwoFactorChallenge:
        """Commit a session, a first-factor proof, or one counted failure, never two."""

        candidate, password_matches = await self._verify_password(command)
        attempted_at = self._clock()
        outcome: EstablishedSession | PendingTwoFactorChallenge | None = None

        async with self._unit_of_work.transaction() as transaction:
            current = await transaction.lock_authentication_candidate(candidate.user_id)
            if current is None:
                raise InvalidCredentialsError
            if _password_login_is_locked(current, attempted_at):
                # Leave the lock as it is: extending it on every attempt would let an
                # attacker hold the account locked forever with one request per window.
                pass
            elif password_matches:
                outcome = await self._accept(transaction, candidate, current, command, attempted_at)
            else:
                await self._record_failed_attempt(transaction, current, attempted_at)

        if outcome is None:
            raise InvalidCredentialsError
        return outcome

    async def _accept(
        self,
        transaction: LoginTransaction,
        candidate: AuthenticationCandidate,
        current: AuthenticationCandidate,
        command: LoginCommand,
        accepted_at: datetime,
    ) -> EstablishedSession | PendingTwoFactorChallenge:
        """Stage the result of a correct password against the locked, unchanged account."""
        _require_unchanged_active_account(candidate, current)
        if current.password_failed_attempts:
            await transaction.reset_failed_password_attempts(current.user_id)
        challenge = self._new_challenge(current, command, accepted_at)
        if challenge is not None:
            transaction.add_two_factor_challenge(challenge[0])
            return challenge[1]
        return self._stage_session(transaction, current, accepted_at)

    async def _record_failed_attempt(
        self,
        transaction: LoginTransaction,
        current: AuthenticationCandidate,
        attempted_at: datetime,
    ) -> None:
        """Count one wrong password and lock the account at the limit.

        A stored lock that has already expired means the previous window is over, so
        counting restarts at one instead of locking again on the first new mistake.
        """
        failed_attempts = (
            1 if current.password_locked_until is not None else current.password_failed_attempts + 1
        )
        locked_until = (
            attempted_at + PASSWORD_LOCK_DURATION
            if failed_attempts >= MAX_FAILED_PASSWORD_ATTEMPTS
            else None
        )
        await transaction.record_failed_password_attempt(
            current.user_id,
            failed_attempts,
            locked_until,
        )

    def _new_challenge(
        self,
        candidate: AuthenticationCandidate,
        command: LoginCommand,
        created_at: datetime,
    ) -> tuple[NewTwoFactorChallenge, PendingTwoFactorChallenge] | None:
        """Prepare one challenge only for a snapshot that already requires 2FA."""
        if not candidate.two_factor_enabled:
            return None
        if self._challenge_issuer is None:
            raise InvalidCredentialsError
        credential = self._challenge_issuer.issue()
        expires_at = created_at + self._challenge_ttl
        return (
            NewTwoFactorChallenge(
                challenge_id=uuid4(),
                user_id=candidate.user_id,
                challenge_hash=credential.lookup_key,
                authenticated_security_version=candidate.security_version,
                refresh_token_delivery=command.refresh_token_delivery,
                created_at=created_at,
                expires_at=expires_at,
            ),
            PendingTwoFactorChallenge(
                challenge=credential.client_value,
                expires_at=expires_at,
            ),
        )

    def _stage_session(
        self,
        transaction: LoginTransaction,
        account: AuthenticationCandidate,
        created_at: datetime,
    ) -> EstablishedSession:
        """Stage ordinary credentials only when the account does not require 2FA."""
        session_id = uuid4()
        refresh_credential = self._refresh_credential_issuer.issue()
        session_expires_at = created_at + self._session_ttl
        transaction.add_session(
            NewSession(
                session_id=session_id,
                user_id=account.user_id,
                refresh_token_hash=refresh_credential.lookup_key,
                created_at=created_at,
                expires_at=session_expires_at,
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
            session_expires_at=session_expires_at,
            user_id=account.user_id,
            is_staff=account.is_staff,
        )

    async def _verify_password(
        self,
        command: LoginCommand,
    ) -> tuple[AuthenticationCandidate, bool]:
        """Release the snapshot resource before one indistinguishable password check.

        The hash always runs, also for an unknown email and for a locked account, so
        neither case answers faster than an ordinary wrong password. Only an unknown
        email is rejected here; a known account continues to the locked transaction
        so its failure can be counted.
        """

        normalized_email = command.email.strip().lower()
        candidate = await self._unit_of_work.find_authentication_candidate(normalized_email)
        password_verification_hash = candidate.password_hash if candidate is not None else None
        password_matches = await self._password_verifier.verify(
            command.password,
            password_verification_hash,
        )
        if candidate is None:
            raise InvalidCredentialsError
        return candidate, password_matches


def _password_login_is_locked(account: AuthenticationCandidate, checked_at: datetime) -> bool:
    """Tell whether a lock set by earlier failures is still running."""
    return account.password_locked_until is not None and account.password_locked_until > checked_at


def _require_unchanged_active_account(
    candidate: AuthenticationCandidate,
    current: AuthenticationCandidate,
) -> None:
    """Reject a suspension, password change, or version change that raced with hashing."""
    if (
        current.status != "active"
        or current.password_hash != candidate.password_hash
        or current.security_version != candidate.security_version
        or current.two_factor_enabled != candidate.two_factor_enabled
    ):
        raise InvalidCredentialsError
