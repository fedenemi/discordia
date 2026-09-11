"""Coordinate credential authentication through persistence and crypto ports."""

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
    """Snapshot the security fields that must remain stable through login."""

    user_id: UUID
    password_hash: str
    status: str
    security_version: int
    is_staff: bool


@dataclass(frozen=True)
class NewSession:
    """Describe the session row to persist after credentials are accepted."""

    session_id: UUID
    user_id: UUID
    refresh_token_hash: bytes
    created_at: datetime
    expires_at: datetime


@dataclass(frozen=True)
class RefreshTokenMaterial:
    """Keep the client token beside, but distinct from, its storage hash."""

    token: str
    digest: bytes


@dataclass(frozen=True)
class EstablishedSession:
    """Return the complete transport-neutral result of successful login."""

    access_token: str
    access_token_expires_at: datetime
    refresh_token: str
    session_id: UUID
    session_expires_at: datetime
    user_id: UUID
    is_staff: bool


@dataclass(frozen=True)
class LoginCommand:
    """Carry untrusted credentials from transport to the login use case."""

    email: str
    password: str


class LoginTransaction(Protocol):
    """Expose the persistence operations requiring one atomic transaction."""

    async def lock_authentication_candidate(self, user_id: UUID) -> AuthenticationCandidate | None:
        """Lock and return current account security state."""
        ...

    def add_session(self, new_session: NewSession) -> None:
        """Stage a new session in the active transaction."""
        ...


class LoginUnitOfWork(Protocol):
    """Own short snapshot reads and atomic session-establishment transactions."""

    async def find_authentication_candidate(self, email: str) -> AuthenticationCandidate | None:
        """Return a detached snapshot without retaining database resources."""
        ...

    def transaction(self) -> AbstractAsyncContextManager[LoginTransaction]:
        """Open the atomic lock, recheck, and session-insert boundary."""
        ...


class PasswordVerifier(Protocol):
    """Verify one password asynchronously using a stored or dummy hash."""

    async def verify(self, password: str, encoded_hash: str | None) -> bool:
        """Compare one password without blocking the caller's event loop."""
        ...


class RefreshTokenFactory(Protocol):
    """Create opaque refresh material and its non-reversible storage form."""

    def create(self) -> RefreshTokenMaterial:
        """Generate plaintext refresh material and its storage digest."""
        ...


class AccessTokenIssuer(Protocol):
    """Sign a short-lived access token for one persisted session identity."""

    def issue(
        self,
        *,
        user_id: UUID,
        session_id: UUID,
        security_version: int,
        issued_at: datetime,
    ) -> tuple[str, datetime]:
        """Sign an access token for the accepted account and session."""
        ...


class LoginService:
    """Authenticate a stable account snapshot and commit one new session."""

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
        """Bind persistence and cryptographic contracts to the login policy."""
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
        """Create a session only if credentials and locked security state agree."""
        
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
        """Read without a lasting transaction and verify one real or dummy hash."""
        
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
        """Lock the account and reject security changes made during verification."""
        
        locked = await transaction.lock_authentication_candidate(candidate.user_id)
        if (
            locked is None
            or locked.status != "active"
            or locked.password_hash != candidate.password_hash
            or locked.security_version != candidate.security_version
        ):
            raise InvalidCredentialsError
        return locked
