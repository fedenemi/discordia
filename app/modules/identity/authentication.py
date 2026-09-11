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
    password_hash: str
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
class RefreshTokenMaterial:
    """Pair the one-time plaintext credential with the digest safe to persist."""

    token: str
    digest: bytes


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


class RefreshTokenFactory(Protocol):
    """Keep refresh-token entropy and storage transformation outside login policy."""

    def create(self) -> RefreshTokenMaterial:
        """Return client material alongside only the value permitted in persistence."""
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
    ) -> tuple[str, datetime]:
        """Bind immutable user/session security identity to an explicit expiry."""
        ...


class LoginService:
    """Enforce credential, race-check, and issuance ordering for one login attempt."""

    def __init__(
        self,
        *,
        unit_of_work: LoginUnitOfWork,
        password_verifier: PasswordVerifier,
        refresh_tokens: RefreshTokenFactory,
        access_tokens: AccessTokenIssuer,
        session_ttl_seconds: int,
        clock: Callable[[], datetime] | None = None,
        uuid_factory: Callable[[], UUID] = uuid4,
    ) -> None:
        """Accept narrow ports so login policy remains independent and directly testable."""
        self._unit_of_work = unit_of_work
        self._password_verifier = password_verifier
        self._refresh_tokens = refresh_tokens
        self._access_tokens = access_tokens
        self._session_ttl = timedelta(seconds=session_ttl_seconds)
        self._clock = clock or (lambda: datetime.now(UTC))
        self._uuid_factory = uuid_factory

    async def establish(
        self,
        command: LoginCommand,
    ) -> EstablishedSession:
        """Return credentials only after the unchanged account and session commit together."""

        candidate = await self._authenticate(command)
        now = self._clock()
        session_id = self._uuid_factory()
        refresh = self._refresh_tokens.create()
        session_expires_at = now + self._session_ttl

        new_session = NewSession(
            session_id=session_id,
            user_id=candidate.user_id,
            refresh_token_hash=refresh.digest,
            created_at=now,
            expires_at=session_expires_at,
        )

        async with self._unit_of_work.transaction() as transaction:
            account = await self._lock_unchanged_candidate(transaction, candidate)
            transaction.add_session(new_session)
            access_token, access_expires_at = self._access_tokens.issue(
                user_id=account.user_id,
                session_id=session_id,
                security_version=account.security_version,
                issued_at=now,
            )

        return EstablishedSession(
            access_token=access_token,
            access_token_expires_at=access_expires_at,
            refresh_token=refresh.token,
            session_id=session_id,
            session_expires_at=session_expires_at,
            user_id=account.user_id,
            is_staff=account.is_staff,
        )

    async def _authenticate(self, command: LoginCommand) -> AuthenticationCandidate:
        """Release the snapshot resource before one indistinguishable password check."""

        email = command.email.strip().lower()
        candidate = await self._unit_of_work.find_authentication_candidate(email)
        encoded_hash = candidate.password_hash if candidate is not None else None
        password_matches = await self._password_verifier.verify(command.password, encoded_hash)
        if candidate is None or not password_matches:
            raise InvalidCredentialsError
        return candidate

    async def _lock_unchanged_candidate(
        self,
        transaction: LoginTransaction,
        candidate: AuthenticationCandidate,
    ) -> AuthenticationCandidate:
        """Reject a suspension, password change, or version change that raced with hashing."""

        locked = await transaction.lock_authentication_candidate(candidate.user_id)
        if (
            locked is None
            or locked.status != "active"
            or locked.password_hash != candidate.password_hash
            or locked.security_version != candidate.security_version
        ):
            raise InvalidCredentialsError
        return locked
