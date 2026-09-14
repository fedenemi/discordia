"""Coordinate current-session validation, refresh rotation, and logout.

Gateway verifies the access JWT's signature and immutable claims before asking
``SessionLifecycleService`` whether those claims still name a current Users-owned
session. Refresh and logout instead authenticate with the opaque refresh credential.
The service keeps those policies independent of HTTP and SQLAlchemy while narrow
store operations provide the required atomicity.
"""

from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Protocol
from uuid import UUID, uuid4

from app.modules.identity.authentication import RefreshTokenMaterial


class InvalidSessionError(Exception):
    """Hide which credential, account, or session state rejected an operation."""


@dataclass(frozen=True)
class SessionReference:
    """Carry the immutable JWT claims already verified by Gateway."""

    user_id: UUID
    session_id: UUID
    security_version: int


@dataclass(frozen=True)
class CurrentSession:
    """Represent the current identity state returned by Users persistence."""

    user_id: UUID
    session_id: UUID
    security_version: int
    is_staff: bool
    expires_at: datetime


@dataclass(frozen=True)
class RefreshedSession:
    """Return rotated credentials only after their replacement hash commits."""

    access_token: str
    access_token_expires_at: datetime
    refresh_token: str
    session_expires_at: datetime
    user_id: UUID
    session_id: UUID
    security_version: int
    is_staff: bool


class SessionStore(Protocol):
    """Expose the atomic persistence operations required by session policy."""

    async def find_current(
        self,
        reference: SessionReference,
        checked_at: datetime,
    ) -> CurrentSession | None:
        """Return current identity only when every mutable validity check passes."""
        ...

    async def rotate(
        self,
        presented_hash: bytes,
        replacement_hash: bytes,
        rotated_at: datetime,
    ) -> CurrentSession | None:
        """Conditionally replace one active session hash and return its current identity."""
        ...

    async def revoke(
        self,
        presented_hash: bytes,
        revoked_at: datetime,
        event_id: UUID,
    ) -> bool:
        """Atomically revoke once and enqueue its durable notification event."""
        ...


class RefreshTokenDigester(Protocol):
    """Validate opaque refresh-token encoding and derive its lookup-safe digest."""

    def digest(self, token: str) -> bytes | None:
        """Return the token's digest, or ``None`` when its encoding is invalid."""
        ...


class RefreshTokenFactory(Protocol):
    """Create replacement material without exposing randomness policy here."""

    def create(self) -> RefreshTokenMaterial:
        """Return the client credential and only the digest permitted in storage."""
        ...


class SessionAccessTokenIssuer(Protocol):
    """Issue access identity without letting it outlive the absolute session."""

    def issue(
        self,
        *,
        user_id: UUID,
        session_id: UUID,
        security_version: int,
        issued_at: datetime,
        expires_no_later_than: datetime,
    ) -> tuple[str, datetime]:
        """Return a signed token capped by the supplied session expiry."""
        ...


class SessionLifecycleService:
    """Apply the authoritative validity, single-use refresh, and logout rules."""

    def __init__(
        self,
        *,
        store: SessionStore,
        refresh_token_digester: RefreshTokenDigester,
        refresh_tokens: RefreshTokenFactory,
        access_tokens: SessionAccessTokenIssuer,
        clock: Callable[[], datetime] | None = None,
        uuid_factory: Callable[[], UUID] = uuid4,
    ) -> None:
        """Accept replaceable boundaries so security policy can be tested directly."""
        self._store = store
        self._refresh_token_digester = refresh_token_digester
        self._refresh_tokens = refresh_tokens
        self._access_tokens = access_tokens
        self._clock = clock or (lambda: datetime.now(UTC))
        self._uuid_factory = uuid_factory

    async def validate(self, reference: SessionReference) -> CurrentSession:
        """Return current Users identity or one generic invalid-session failure."""
        current = await self._store.find_current(reference, self._clock())
        if current is None:
            raise InvalidSessionError
        return current

    async def refresh(self, token: str) -> RefreshedSession:
        """Rotate one refresh credential and mint identity only after the atomic win."""
        presented_hash = self._refresh_token_digester.digest(token)
        if presented_hash is None:
            raise InvalidSessionError

        replacement = self._refresh_tokens.create()
        now = self._clock()
        current = await self._store.rotate(presented_hash, replacement.digest, now)
        if current is None:
            raise InvalidSessionError

        access_token, access_expires_at = self._access_tokens.issue(
            user_id=current.user_id,
            session_id=current.session_id,
            security_version=current.security_version,
            issued_at=now,
            expires_no_later_than=current.expires_at,
        )
        return RefreshedSession(
            access_token=access_token,
            access_token_expires_at=access_expires_at,
            refresh_token=replacement.token,
            session_expires_at=current.expires_at,
            user_id=current.user_id,
            session_id=current.session_id,
            security_version=current.security_version,
            is_staff=current.is_staff,
        )

    async def logout(self, token: str | None) -> None:
        """Revoke a recognizable current token once while making repeats succeed."""
        if token is None:
            return
        presented_hash = self._refresh_token_digester.digest(token)
        if presented_hash is None:
            return
        await self._store.revoke(presented_hash, self._clock(), self._uuid_factory())
