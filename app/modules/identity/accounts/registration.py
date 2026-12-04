"""Coordinate account registration and initial session establishment.

Registration owns the user-facing account policy: normalize and validate the email,
enforce the parent story's password rules, hash the password without holding database
resources, and ask persistence to atomically create the account, profile, and first
session. It reuses the existing session credentials and token contracts so registering
and logging in establish the same client identity.
"""

import logging
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Protocol
from uuid import UUID, uuid4

from email_validator import EmailNotValidError, validate_email

from app.modules.identity.passwords import require_strong_password
from app.modules.identity.sessions.login import (
    AccessTokenIssuer,
    EstablishedSession,
    NewSession,
    RefreshCredentialIssuer,
)

logger = logging.getLogger(__name__)

_INITIAL_ACCOUNT_STATUS = "active"
_INITIAL_SECURITY_VERSION = 1
_INITIAL_STAFF_STATE = False


class EmailAlreadyRegisteredError(Exception):
    """Report the parent story's deliberate duplicate-email disclosure."""


class InvalidRegistrationEmailError(Exception):
    """Reject malformed email syntax without exposing validator internals."""


class InvalidDisplayNameError(Exception):
    """Reject a display name that becomes empty after boundary normalization."""


@dataclass(frozen=True)
class RegistrationCommand:
    """Carry bounded registration input independently of HTTP and persistence."""

    display_name: str
    email: str
    password: str


@dataclass(frozen=True)
class NewRegistration:
    """Describe all rows that persistence must either commit or roll back together."""

    user_id: UUID
    display_name: str
    email: str
    password_hash: str
    status: str
    security_version: int
    is_staff: bool
    session: NewSession


class PasswordHasher(Protocol):
    """Expose bounded password hashing without selecting its cryptographic adapter."""

    async def hash(self, password: str) -> str:
        """Return a one-way encoded password hash without blocking the event loop."""
        ...


class RegistrationRepository(Protocol):
    """Own the atomic account, profile, and initial-session persistence boundary."""

    async def add(self, registration: NewRegistration) -> None:
        """Commit every registration row or raise without leaving partial state."""
        ...


class RegistrationService:
    """Apply registration policy before committing one account and its first session."""

    def __init__(
        self,
        *,
        repository: RegistrationRepository,
        password_hasher: PasswordHasher,
        refresh_credential_issuer: RefreshCredentialIssuer,
        access_token_issuer: AccessTokenIssuer,
        session_ttl_seconds: int,
        clock: Callable[[], datetime] | None = None,
    ) -> None:
        """Retain the concrete capabilities required by the registration workflow."""
        self._repository = repository
        self._password_hasher = password_hasher
        self._refresh_credential_issuer = refresh_credential_issuer
        self._access_token_issuer = access_token_issuer
        self._session_ttl = timedelta(seconds=session_ttl_seconds)
        self._clock = clock or (lambda: datetime.now(UTC))

    async def register(self, command: RegistrationCommand) -> EstablishedSession:
        """Return session credentials only after every registration row commits."""

        display_name = _normalize_display_name(command.display_name)
        email = _normalize_and_validate_email(command.email)
        require_strong_password(command.password)
        password_hash = await self._password_hasher.hash(command.password)
        user_id = uuid4()

        new_session, established_session = self._prepare_initial_session(
            user_id,
            _INITIAL_SECURITY_VERSION,
            _INITIAL_STAFF_STATE,
        )

        await self._repository.add(
            NewRegistration(
                user_id=user_id,
                display_name=display_name,
                email=email,
                password_hash=password_hash,
                status=_INITIAL_ACCOUNT_STATUS,
                security_version=_INITIAL_SECURITY_VERSION,
                is_staff=_INITIAL_STAFF_STATE,
                session=new_session,
            )
        )
        logger.info(
            "Account registered",
            extra={"user_id": user_id, "session_id": new_session.session_id},
        )
        return established_session

    def _prepare_initial_session(
        self,
        user_id: UUID,
        security_version: int,
        is_staff: bool,
    ) -> tuple[NewSession, EstablishedSession]:
        """Reuse login's lifetimes and credentials for the new account's first session."""
        session_id = uuid4()
        created_at = self._clock()
        expires_at = created_at + self._session_ttl
        refresh_credential = self._refresh_credential_issuer.issue()
        new_session = NewSession(
            session_id=session_id,
            user_id=user_id,
            refresh_token_hash=refresh_credential.lookup_key,
            created_at=created_at,
            expires_at=expires_at,
        )

        access_token, access_expires_at = self._access_token_issuer.issue(
            user_id=user_id,
            session_id=session_id,
            security_version=security_version,
            issued_at=created_at,
        )

        return (
            new_session,
            EstablishedSession(
                access_token=access_token,
                access_token_expires_at=access_expires_at,
                refresh_token=refresh_credential.client_value,
                session_id=session_id,
                session_expires_at=expires_at,
                user_id=user_id,
                is_staff=is_staff,
            ),
        )


def _normalize_display_name(display_name: str) -> str:
    """Store surrounding-whitespace-free names while preserving intentional casing."""
    normalized = display_name.strip()
    if not normalized:
        raise InvalidDisplayNameError
    return normalized


def _normalize_and_validate_email(email: str) -> str:
    """Reuse login normalization and validate syntax without DNS or network access."""
    normalized = email.strip().lower()
    try:
        validate_email(normalized, check_deliverability=False)
    except EmailNotValidError:
        raise InvalidRegistrationEmailError from None
    return normalized
