"""Provide the concrete cryptographic operations required during login.

``authentication.py`` decides *when* a password must be checked and tokens created;
this module defines *how* those security-sensitive operations happen. It verifies
Argon2id password hashes on capacity-limited worker threads, creates unpredictable
refresh tokens while retaining only their SHA-256 digests for database storage, and
signs short-lived access tokens with the Users service's RSA private key. Centralizing
these details makes their algorithms and resource limits explicit and replaceable
without rewriting the login workflow.
"""

import base64
import hashlib
import secrets
from datetime import datetime, timedelta
from pathlib import Path
from uuid import UUID

import jwt
from anyio import CapacityLimiter, to_thread
from cryptography.hazmat.primitives.asymmetric.rsa import RSAPrivateKey
from cryptography.hazmat.primitives.serialization import load_pem_private_key
from pwdlib import PasswordHash

from app.modules.identity.authentication import RefreshTokenMaterial

_DUMMY_PASSWORD_HASH = (
    "$argon2id$v=19$m=65536,t=3,p=4$QbbcqKRjjswl7QImrYxfcQ$"
    "pl17vSX0dojDWD21Z2j5ld5s9s5ZS/g/2fJEBjjPG1Q"
)


class Argon2PasswordVerifier:
    """Bound memory-hard work and make known and unknown account timing less distinct."""

    def __init__(self, max_concurrency: int) -> None:
        """Share one limiter across requests so concurrent hashes cannot grow unbounded."""
        self._password_hash = PasswordHash.recommended()
        self._limiter = CapacityLimiter(max_concurrency)

    async def verify(self, password: str, encoded_hash: str | None) -> bool:
        """Move memory-hard work off the event loop while preserving the concurrency cap."""
        # execute _verify_sync without blockin event loop.
        return await to_thread.run_sync(
            self._verify_sync,
            password,
            encoded_hash,
            limiter=self._limiter,
        )

    def _verify_sync(self, password: str, encoded_hash: str | None) -> bool:
        """Always run Argon2id but force the unknown-account dummy path to fail."""
        # dummy hash used if the email doesn't exists.
        candidate_hash = encoded_hash or _DUMMY_PASSWORD_HASH
        matches = self._password_hash.verify(password, candidate_hash)
        return matches if encoded_hash is not None else False


class SecureRefreshTokenFactory:
    """Create high-entropy bearer credentials whose database form is not directly usable."""

    def create(self) -> RefreshTokenMaterial:
        """Encode raw entropy for the client and hash those same bytes for indexed lookup."""
        token_bytes = secrets.token_bytes(32)
        token = base64.urlsafe_b64encode(token_bytes).rstrip(b"=").decode("ascii")
        return RefreshTokenMaterial(token=token, digest=hashlib.sha256(token_bytes).digest())


class RsaAccessTokenIssuer:
    """Preserve the asymmetric boundary: Users can mint tokens; public-key holders cannot."""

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
    ) -> tuple[str, datetime]:
        """Issue only stable identity claims and return the exact expiry used in the JWT."""
        expires_at = issued_at + self._ttl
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
