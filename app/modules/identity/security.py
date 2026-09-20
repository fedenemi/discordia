"""Provide concrete cryptographic operations for authenticated sessions.

Application services decide *when* credentials are checked, rotated, or issued; this
module defines *how* those security-sensitive operations happen. It verifies Argon2id
password hashes on capacity-limited worker threads, creates and parses canonical
refresh tokens while retaining only SHA-256 digests for persistence, and signs
short-lived access tokens with the Users service's RSA private key.
"""

import base64
import binascii
import hashlib
import re
import secrets
from datetime import datetime, timedelta
from pathlib import Path
from uuid import UUID

import jwt
from anyio import CapacityLimiter, to_thread
from cryptography.hazmat.primitives.asymmetric.rsa import RSAPrivateKey
from cryptography.hazmat.primitives.serialization import load_pem_private_key
from pwdlib import PasswordHash

from app.modules.identity.sessions.login import RefreshCredential

_DUMMY_PASSWORD_HASH = (
    "$argon2id$v=19$m=65536,t=3,p=4$QbbcqKRjjswl7QImrYxfcQ$"
    "pl17vSX0dojDWD21Z2j5ld5s9s5ZS/g/2fJEBjjPG1Q"
)
_REFRESH_TOKEN_PATTERN = re.compile(r"^[A-Za-z0-9_-]{43}$")


class Argon2PasswordProcessor:
    """Bound memory-hard password work shared by registration, login, and reset.

    Argon2id runs on worker threads so it cannot block the async event loop. One
    process-wide limiter covers both hashing and verification; separate per-endpoint
    limits would multiply the memory budget under mixed traffic. Unknown-account login
    still performs a dummy verification so the fast path does not become an obvious
    account-existence signal, although exact response-time equality is not promised.
    """

    def __init__(self, max_concurrency: int) -> None:
        """Share one limiter across requests so concurrent hashes cannot grow unbounded."""
        self._password_hash = PasswordHash.recommended()
        self._limiter = CapacityLimiter(max_concurrency)

    async def verify(self, password: str, encoded_hash: str | None) -> bool:
        """Move memory-hard work off the event loop while preserving the concurrency cap."""
        # Execute _verify_sync without blocking the event loop.
        return await to_thread.run_sync(
            self._verify_sync,
            password,
            encoded_hash,
            limiter=self._limiter,
        )

    async def hash(self, password: str) -> str:
        """Hash a new password off the event loop under the shared Argon2 capacity limit."""
        return await to_thread.run_sync(
            self._password_hash.hash,
            password,
            limiter=self._limiter,
        )

    def _verify_sync(self, password: str, encoded_hash: str | None) -> bool:
        """Always run Argon2id but force the unknown-account dummy path to fail."""
        # dummy hash used if the email doesn't exists.
        candidate_hash = encoded_hash or _DUMMY_PASSWORD_HASH
        matches = self._password_hash.verify(password, candidate_hash)
        return matches if encoded_hash is not None else False


class RandomRefreshCredentialIssuer:
    """Create a high-entropy bearer and a non-bearer database lookup key.

    The client receives 256 random bits as canonical unpadded Base64URL. Users stores
    only SHA-256 of those bytes, which permits indexed lookup and rotation without
    retaining a credential that can authenticate a session. A fast deterministic hash
    is appropriate here because the input is uniformly random, unlike a human password.
    """

    def issue(self) -> RefreshCredential:
        """Encode raw entropy for the client and hash those same bytes for indexed lookup."""
        token_bytes = secrets.token_bytes(32)
        client_value = base64.urlsafe_b64encode(token_bytes).rstrip(b"=").decode("ascii")
        return RefreshCredential(
            client_value=client_value,
            lookup_key=hashlib.sha256(token_bytes).digest(),
        )


class Sha256RefreshTokenLookupKeyDeriver:
    """Build indexed SHA-256 lookup keys only from canonical refresh credentials."""

    def derive(self, presented_refresh_token: str) -> bytes | None:
        """Hash exactly 256 bits encoded as canonical unpadded base64url."""
        if _REFRESH_TOKEN_PATTERN.fullmatch(presented_refresh_token) is None:
            return None
        try:
            token_bytes = base64.b64decode(
                presented_refresh_token + "=",
                altchars=b"-_",
                validate=True,
            )
        except (ValueError, binascii.Error):
            return None
        if len(token_bytes) != 32:
            return None
        return hashlib.sha256(token_bytes).digest()


class RsaAccessTokenIssuer:
    """Keep access-token minting authority inside Users through asymmetric signing.

    RS256 lets Gateway verify with a public key without gaining the ability to create
    identities, which a shared-secret algorithm would grant every verifier. Tokens carry
    only stable identity and session claims; mutable account state and authorization are
    deliberately checked elsewhere. The optional expiry cap prevents a refreshed access
    token from outliving its absolute database session.
    """

    def __init__(
        self,
        *,
        private_key: RSAPrivateKey,
        key_id: str,
        issuer: str,
        audience: str,
        ttl_seconds: int,
    ) -> None:
        """Reject weak keys once, then retain immutable policy for all issued tokens."""
        if private_key.key_size < 2048:
            raise ValueError("RSA signing keys must be at least 2048 bits")
        self._private_key = private_key
        self._key_id = key_id
        self._issuer = issuer
        self._audience = audience
        self._ttl = timedelta(seconds=ttl_seconds)

    @classmethod
    def from_private_key_path(
        cls,
        path: Path,
        *,
        key_id: str,
        issuer: str,
        audience: str,
        ttl_seconds: int,
    ) -> "RsaAccessTokenIssuer":
        """Fail application startup before serving when signing material is absent or invalid."""
        loaded_key = load_pem_private_key(path.read_bytes(), password=None)
        if not isinstance(loaded_key, RSAPrivateKey):
            raise ValueError("access-token signing key must be an RSA private key")
        return cls(
            private_key=loaded_key,
            key_id=key_id,
            issuer=issuer,
            audience=audience,
            ttl_seconds=ttl_seconds,
        )

    def issue(
        self,
        *,
        user_id: UUID,
        session_id: UUID,
        security_version: int,
        issued_at: datetime,
        expires_no_later_than: datetime | None = None,
    ) -> tuple[str, datetime]:
        """Issue only stable identity claims and return the exact expiry used in the JWT."""
        expires_at = issued_at + self._ttl
        if expires_no_later_than is not None:
            expires_at = min(expires_at, expires_no_later_than)
        if expires_at <= issued_at:
            raise ValueError("access-token expiry must be later than issuance")
        token = jwt.encode(
            {
                "iss": self._issuer,
                "aud": self._audience,
                "sub": str(user_id),
                "sid": str(session_id),
                "sv": security_version,
                "iat": issued_at,
                "nbf": issued_at,
                "exp": expires_at,
            },
            self._private_key,
            algorithm="RS256",
            headers={"kid": self._key_id, "typ": "JWT"},
        )
        return token, expires_at
