"""Define the application-level workflow for logging a user in.

``LoginService`` decides the order of the operation: load an authentication
snapshot, verify the password, lock and recheck the user, create a persistent login
session, and only then return tokens. The protocols in this module describe the
database and cryptographic capabilities that workflow needs without choosing
SQLAlchemy, Argon2, or JWT implementations. Concrete implementations are assembled
in ``app.core.factory``, which also makes this workflow straightforward to test.
"""

from collections.abc import Callable
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Protocol
from uuid import UUID, uuid4


class InvalidCredentialsError(Exception):
    """Hide whether an email, password, or account state rejected login."""


@dataclass(frozen=True)
class AuthenticationCandidate:
    """Carry detached security state for the post-hash race check."""

    user_id: UUID
    password_hash: str | None
    status: str
    security_version: int
    is_staff: bool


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
class LoginCommand:
    """Keep untrusted credentials transport-neutral so normalization remains a use-case rule."""

    email: str
    password: str


class LoginTransaction(Protocol):
    """Limit application access to operations valid inside the atomic write scope."""

    async def lock_authentication_candidate(self, user_id: UUID) -> AuthenticationCandidate | None:
        """Hold account security state stable until session insertion commits or rolls back."""
        ...

    def add_session(self, new_session: NewSession) -> None:
        """Stage insertion without giving the application direct commit control."""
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
    transaction then locks and rechecks password hash, status, and security version;
    suspension or credential changes that raced with verification therefore cannot
    create a session from stale state. Credentials are returned only after insertion
    commits, and every rejected credential or account state uses one public failure.
    """

    def __init__(
        self,
        *,
        unit_of_work: LoginUnitOfWork,
        password_verifier: PasswordVerifier,
        refresh_credential_issuer: RefreshCredentialIssuer,
        access_token_issuer: AccessTokenIssuer,
        session_ttl_seconds: int,
        clock: Callable[[], datetime] | None = None,
    ) -> None:
        """Accept narrow ports so login policy remains independent and directly testable."""
        self._unit_of_work = unit_of_work
        self._password_verifier = password_verifier
        self._refresh_credential_issuer = refresh_credential_issuer
        self._access_token_issuer = access_token_issuer
        self._session_ttl = timedelta(seconds=session_ttl_seconds)
        self._clock = clock or (lambda: datetime.now(UTC))

    async def establish(
        self,
        command: LoginCommand,
    ) -> EstablishedSession:
        """Return credentials only after the unchanged account and session commit together."""

        candidate = await self._authenticate(command)
        session_started_at = self._clock()
        session_id = uuid4()
        refresh_credential = self._refresh_credential_issuer.issue()
        session_expires_at = session_started_at + self._session_ttl

        new_session = NewSession(
            session_id=session_id,
            user_id=candidate.user_id,
            refresh_token_hash=refresh_credential.lookup_key,
            created_at=session_started_at,
            expires_at=session_expires_at,
        )

        async with self._unit_of_work.transaction() as transaction:
            confirmed_account = await self._lock_unchanged_candidate(transaction, candidate)
            transaction.add_session(new_session)
            access_token, access_expires_at = self._access_token_issuer.issue(
                user_id=confirmed_account.user_id,
                session_id=session_id,
                security_version=confirmed_account.security_version,
                issued_at=session_started_at,
            )

        return EstablishedSession(
            access_token=access_token,
            access_token_expires_at=access_expires_at,
            refresh_token=refresh_credential.client_value,
            session_id=session_id,
            session_expires_at=session_expires_at,
            user_id=confirmed_account.user_id,
            is_staff=confirmed_account.is_staff,
        )

    async def _authenticate(self, command: LoginCommand) -> AuthenticationCandidate:
        """Release the snapshot resource before one indistinguishable password check."""

        normalized_email = command.email.strip().lower()
        candidate = await self._unit_of_work.find_authentication_candidate(normalized_email)
        password_verification_hash = candidate.password_hash if candidate is not None else None
        password_matches = await self._password_verifier.verify(
            command.password,
            password_verification_hash,
        )
        if candidate is None or not password_matches:
            raise InvalidCredentialsError
        return candidate

    async def _lock_unchanged_candidate(
        self,
        transaction: LoginTransaction,
        candidate: AuthenticationCandidate,
    ) -> AuthenticationCandidate:
        """Reject a suspension, password change, or version change that raced with hashing."""

        current_candidate = await transaction.lock_authentication_candidate(candidate.user_id)
        if (
            current_candidate is None
            or current_candidate.status != "active"
            or current_candidate.password_hash != candidate.password_hash
            or current_candidate.security_version != candidate.security_version
        ):
            raise InvalidCredentialsError
        return current_candidate
