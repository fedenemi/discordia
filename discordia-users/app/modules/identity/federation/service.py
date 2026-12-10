"""Own Google login orchestration and the Users transaction contract.

The provider proves identity outside database transactions. Users owns account
linking, account status, challenge consumption and creation of its own session;
transport and SQL adapters cannot make those security decisions independently.
"""

import hashlib
import logging
import secrets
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
    PasswordVerifier,
    RefreshCredentialIssuer,
)

logger = logging.getLogger(__name__)


class InvalidFederatedProofError(Exception):
    """Hide which proof, challenge, or account state rejected authentication."""


class FederationUnavailableError(Exception):
    """Report disabled federation or unavailable Google verification keys safely."""


class FederatedRegistrationRequiredError(Exception):
    """Require local registration when Google cannot prove current email ownership."""


class FederatedLinkRequiredError(Exception):
    """Require proof of the existing local account before its first provider link."""


class FederationConflictError(Exception):
    """Ask for a new explicit attempt after a concurrent account or link won."""


@dataclass(frozen=True)
class GoogleIdentity:
    """Carry verified facts without deciding which local account they authorize.

    ``authoritative_email`` distinguishes Gmail/verified Workspace from a Google
    Account whose external email was only verified at some point in the past.
    New Google-only accounts require current provider authority over the mailbox.
    """

    subject: str
    email: str
    display_name: str
    authoritative_email: bool


@dataclass(frozen=True)
class FederationAccount:
    """Detach account security and presentation fields before expensive verification."""

    user_id: UUID
    email: str
    display_name: str
    password_hash: str | None
    status: str
    security_version: int
    is_staff: bool
    linked: bool


@dataclass(frozen=True)
class GoogleChallenge:
    """Return the in-memory bearer challenge and the nonce Google must sign."""

    challenge: str
    nonce: str


class GoogleProofVerifier(Protocol):
    """Verify external identity without letting provider I/O own account policy."""

    async def verify(self, proof: str, nonce: str) -> GoogleIdentity:
        """Check signature, client audience, issuer, times and the exact signed nonce."""
        ...


class FederationTransaction(Protocol):
    """Expose writes inside one account-first, atomic identity/session boundary."""

    async def lock_account(self, user_id: UUID, subject: str) -> FederationAccount | None:
        """Acquire the shared account-first lock; policy must recheck the detached snapshot."""
        ...

    async def create_account(self, user_id: UUID, identity: GoogleIdentity) -> FederationAccount:
        """Stage a passwordless account/profile; let email uniqueness arbitrate races."""
        ...

    async def link_identity(self, user_id: UUID, subject: str) -> bool:
        """Insert a link only when it neither moves a subject nor replaces an existing link."""
        ...

    async def consume_challenge(self, nonce: str, now: datetime) -> bool:
        """Delete one unexpired nonce conditionally, rolling back with a failed session write."""
        ...

    def add_session(self, session: NewSession) -> None:
        """Stage only the refresh hash; commit belongs to the complete identity transaction."""
        ...


class FederationUnitOfWork(Protocol):
    """Release snapshot resources before Google or password work; commit writes together."""

    async def create_challenge(self, nonce: str, now: datetime) -> None:
        """Persist the digest with a fixed deadline and prune a bounded expired batch."""
        ...

    async def find_account(self, subject: str, email: str) -> FederationAccount | None:
        """Prefer the stable subject to email, then release DB resources before verification."""
        ...

    def transaction(self) -> AbstractAsyncContextManager[FederationTransaction]:
        """Commit account, link, nonce consumption and session together or undo them all."""
        ...


def challenge_nonce(challenge: str) -> str:
    """Bind the Google nonce to a random challenge without retaining its bearer value."""
    return hashlib.sha256(challenge.encode("ascii")).hexdigest()


class GoogleChallengeService:
    """Create five-minute single-use attempts shared across Users replicas.

    Only the digest is stored. Knowing the nonce in a Google ID token does not
    reveal the client-held challenge. Expiry is absolute; retries never extend it.
    """

    def __init__(
        self, repository: FederationUnitOfWork, clock: Callable[[], datetime] | None = None
    ) -> None:
        """Retain only the database boundary and the clock that defines absolute expiry."""
        self._repository = repository
        self._clock = clock or (lambda: datetime.now(UTC))

    async def create(self) -> GoogleChallenge:
        challenge = secrets.token_urlsafe(32)
        nonce = challenge_nonce(challenge)
        await self._repository.create_challenge(nonce, self._clock())
        return GoogleChallenge(challenge, nonce)


@dataclass(frozen=True)
class FederatedLoginResult:
    """Return a committed Discordia session with its local presentation identity."""

    session: EstablishedSession
    email: str
    display_name: str


class GoogleLoginService:
    """Exchange Google identity for the existing Discordia session lifecycle.

    First linking requires both Google proof and the existing local password:
    registration has never verified local mailbox ownership, so email equality
    alone could join a victim to an account whose password an attacker knows.
    Once linked, Google's stable subject identifies the local account even if
    Google's email changes. Provider calls and Argon2 run outside DB locks.
    """

    def __init__(
        self,
        *,
        unit_of_work: FederationUnitOfWork,
        verifier: GoogleProofVerifier,
        password_verifier: PasswordVerifier,
        refresh_credential_issuer: RefreshCredentialIssuer,
        access_token_issuer: AccessTokenIssuer,
        session_ttl_seconds: int,
        clock: Callable[[], datetime] | None = None,
    ) -> None:
        """Reuse session issuers and password verification without opening external resources."""
        self._unit_of_work = unit_of_work
        self._verifier = verifier
        self._password_verifier = password_verifier
        self._refresh_issuer = refresh_credential_issuer
        self._access_issuer = access_token_issuer
        self._session_ttl = timedelta(seconds=session_ttl_seconds)
        self._clock = clock or (lambda: datetime.now(UTC))

    async def establish(
        self,
        *,
        challenge: str,
        proof: str,
        link_password: str | None = None,
    ) -> FederatedLoginResult:
        """Consume one challenge and commit account/link/session as a single transition.

        A concurrent first registration or identity link may win a unique constraint;
        callers must start a new explicit login rather than replaying this mutation.
        Failed verification or persistence returns no credential and rolls back all
        writes. Lost successful responses cannot recover their refresh bearer.
        """
        nonce = challenge_nonce(challenge)
        identity = await self._verifier.verify(proof, nonce)
        candidate = await self._unit_of_work.find_account(identity.subject, identity.email)
        if candidate is None and not identity.authoritative_email:
            raise FederatedRegistrationRequiredError
        await self._authenticate_existing(candidate, link_password)
        async with self._unit_of_work.transaction() as transaction:
            account = await self._resolve_account(transaction, candidate, identity)
            now = self._clock()
            if not await transaction.consume_challenge(nonce, now):
                raise InvalidFederatedProofError
            if not await transaction.link_identity(account.user_id, identity.subject):
                raise InvalidFederatedProofError
            new_session, result = self._prepare_session(account, now)
            transaction.add_session(new_session)
        logger.info(
            "Google login succeeded",
            extra={
                "user_id": account.user_id,
                "session_id": new_session.session_id,
                "account_created": candidate is None,
                "identity_linked": candidate is not None and not candidate.linked,
            },
        )
        return result

    async def _authenticate_existing(
        self,
        candidate: FederationAccount | None,
        password: str | None,
    ) -> None:
        """Prove both sides before the first link; linked subjects need only Google."""
        if candidate is None:
            return
        if candidate.status != "active":
            raise InvalidFederatedProofError
        if candidate.linked:
            return
        if password is None:
            raise FederatedLinkRequiredError
        if not await self._password_verifier.verify(password, candidate.password_hash):
            raise InvalidFederatedProofError

    async def _resolve_account(
        self,
        transaction: FederationTransaction,
        candidate: FederationAccount | None,
        identity: GoogleIdentity,
    ) -> FederationAccount:
        """Recheck account security under the shared account-first lock order.

        Google and password verification can take time. Suspension, password reset
        or another security transition during that interval must invalidate the
        snapshot before it creates a new session. New email conflicts are surfaced
        safely; the repository never makes a linking policy decision on our behalf.
        """
        if candidate is None:
            return await transaction.create_account(uuid4(), identity)
        current = await transaction.lock_account(candidate.user_id, identity.subject)
        if (
            current is None
            or current.status != "active"
            or current.security_version != candidate.security_version
            or current.password_hash != candidate.password_hash
            or current.linked != candidate.linked
        ):
            raise InvalidFederatedProofError
        return current

    def _prepare_session(
        self,
        account: FederationAccount,
        now: datetime,
    ) -> tuple[NewSession, FederatedLoginResult]:
        """Reuse login's token issuers, hashed refresh storage and fixed seven-day limit."""
        session_id = uuid4()
        refresh = self._refresh_issuer.issue()
        expires_at = now + self._session_ttl
        token, access_expiry = self._access_issuer.issue(
            user_id=account.user_id,
            session_id=session_id,
            security_version=account.security_version,
            issued_at=now,
            expires_no_later_than=expires_at,
        )
        established = EstablishedSession(
            token,
            access_expiry,
            refresh.client_value,
            session_id,
            expires_at,
            account.user_id,
            account.is_staff,
        )
        return (
            NewSession(session_id, account.user_id, refresh.lookup_key, now, expires_at),
            FederatedLoginResult(established, account.email, account.display_name),
        )
