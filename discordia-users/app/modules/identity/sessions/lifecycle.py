"""Coordinate current-session validation, refresh rotation, and logout.

Gateway verifies the access JWT's signature and immutable claims before asking
``SessionLifecycleService`` whether those claims still name a current Users-owned
session. Refresh and logout instead authenticate with the opaque refresh credential.
The service keeps those policies independent of HTTP and SQLAlchemy while narrow
repository operations provide the required atomicity.
"""

import logging
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Protocol
from uuid import UUID

from app.modules.identity.sessions.login import AccessTokenIssuer, RefreshCredentialIssuer

logger = logging.getLogger(__name__)


class InvalidSessionError(Exception):
    """Hide which credential, account, or session state rejected an operation."""


@dataclass(frozen=True)
class SessionValidationClaims:
    """Carry the immutable JWT claims already verified by Gateway."""

    user_id: UUID
    session_id: UUID
    security_version: int


@dataclass(frozen=True)
class CurrentSessionIdentity:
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


class SessionLifecycleRepository(Protocol):
    """Expose the atomic persistence operations required by session policy."""

    async def find_current_identity(
        self,
        claims: SessionValidationClaims,
        checked_at: datetime,
    ) -> CurrentSessionIdentity | None:
        """Return current identity only when every mutable validity check passes."""
        ...

    async def rotate_refresh_token(
        self,
        presented_lookup_key: bytes,
        replacement_lookup_key: bytes,
        rotated_at: datetime,
    ) -> CurrentSessionIdentity | None:
        """Conditionally replace one active session hash and return its current identity."""
        ...

    async def revoke_session(
        self,
        presented_lookup_key: bytes,
        revoked_at: datetime,
    ) -> bool:
        """Atomically revoke once and enqueue its durable notification event."""
        ...


class RefreshTokenLookupKeyDeriver(Protocol):
    """Validate opaque refresh-token encoding and derive its safe lookup key."""

    def derive(self, presented_refresh_token: str) -> bytes | None:
        """Return a lookup key, or ``None`` when the credential encoding is invalid."""
        ...


class SessionLifecycleService:
    """Apply authoritative validation, single-use refresh, and idempotent logout.

    Gateway has already authenticated immutable JWT claims, but only Users can decide
    whether their account and database session remain current. Refresh rotates the
    stored lookup key before returning its replacement and caps access-token expiry at
    the session's fixed deadline. Logout deliberately treats absent, malformed, unknown,
    and previously revoked credentials as success so retries cannot enumerate sessions.
    """

    def __init__(
        self,
        *,
        session_repository: SessionLifecycleRepository,
        refresh_token_lookup_key_deriver: RefreshTokenLookupKeyDeriver,
        refresh_credential_issuer: RefreshCredentialIssuer,
        access_token_issuer: AccessTokenIssuer,
        clock: Callable[[], datetime] | None = None,
    ) -> None:
        """Accept replaceable boundaries so security policy can be tested directly."""
        self._session_repository = session_repository
        self._refresh_token_lookup_key_deriver = refresh_token_lookup_key_deriver
        self._refresh_credential_issuer = refresh_credential_issuer
        self._access_token_issuer = access_token_issuer
        self._clock = clock or (lambda: datetime.now(UTC))

    async def validate(self, claims: SessionValidationClaims) -> CurrentSessionIdentity:
        """Return current Users identity or one generic invalid-session failure."""
        current_identity = await self._session_repository.find_current_identity(
            claims,
            self._clock(),
        )
        if current_identity is None:
            logger.debug(
                "Session validation rejected",
                extra={"user_id": claims.user_id, "session_id": claims.session_id},
            )
            raise InvalidSessionError
        return current_identity

    async def refresh(self, presented_refresh_token: str) -> RefreshedSession:
        """Rotate one refresh credential and mint identity only after the atomic win.

        Persistence conditionally replaces the lookup key under account-then-session
        locks. Concurrent requests presenting the same bearer can start, but only the
        winner still finds that key. There is no grace copy: losing the response after
        commit requires login again rather than weakening the single-use guarantee.
        """
        presented_lookup_key = self._refresh_token_lookup_key_deriver.derive(
            presented_refresh_token
        )
        if presented_lookup_key is None:
            logger.info("Session refresh rejected", extra={"reason": "malformed_credential"})
            raise InvalidSessionError

        replacement_credential = self._refresh_credential_issuer.issue()
        rotated_at = self._clock()
        current_identity = await self._session_repository.rotate_refresh_token(
            presented_lookup_key,
            replacement_credential.lookup_key,
            rotated_at,
        )
        if current_identity is None:
            logger.info("Session refresh rejected", extra={"reason": "no_current_session"})
            raise InvalidSessionError

        logger.info(
            "Session refreshed",
            extra={"user_id": current_identity.user_id, "session_id": current_identity.session_id},
        )
        access_token, access_expires_at = self._access_token_issuer.issue(
            user_id=current_identity.user_id,
            session_id=current_identity.session_id,
            security_version=current_identity.security_version,
            issued_at=rotated_at,
            expires_no_later_than=current_identity.expires_at,
        )
        return RefreshedSession(
            access_token=access_token,
            access_token_expires_at=access_expires_at,
            refresh_token=replacement_credential.client_value,
            session_expires_at=current_identity.expires_at,
            user_id=current_identity.user_id,
            session_id=current_identity.session_id,
            security_version=current_identity.security_version,
            is_staff=current_identity.is_staff,
        )

    async def logout(self, presented_refresh_token: str | None) -> None:
        """Revoke a recognizable current token once while making repeats succeed."""
        if presented_refresh_token is None:
            return
        presented_lookup_key = self._refresh_token_lookup_key_deriver.derive(
            presented_refresh_token
        )
        if presented_lookup_key is None:
            return
        revoked_at = self._clock()
        revoked = await self._session_repository.revoke_session(
            presented_lookup_key,
            revoked_at,
        )
        logger.info("Logout processed", extra={"session_revoked": revoked})
