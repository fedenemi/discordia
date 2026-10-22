"""Protect and verify the secrets used by two-factor authentication.

TOTP seeds are recoverable only inside Users, so they use authenticated encryption
under dedicated runtime key material. Login challenges and recovery codes are random
bearers whose SHA-256 digests are sufficient for indexed persistence. This module
also implements the interoperable RFC 6238 calculation without logging any input.
"""

import base64
import binascii
import hashlib
import hmac
import re
import secrets
import struct
from dataclasses import dataclass
from datetime import datetime
from urllib.parse import quote, urlencode
from uuid import UUID

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from app.modules.identity.sessions.login import OpaqueCredential

TOTP_DIGITS = 6
TOTP_PERIOD_SECONDS = 30
TOTP_WINDOW_STEPS = 1
_OPAQUE_CREDENTIAL_PATTERN = re.compile(r"^[A-Za-z0-9_-]{43}$")
_RECOVERY_CODE_PATTERN = re.compile(r"^[A-Z2-7]{26}$")


class TotpSecretUnavailableError(Exception):
    """Fail closed when encrypted authenticator material cannot be recovered."""


@dataclass(frozen=True)
class ProtectedTotpSecret:
    """Carry ciphertext and its non-secret key selector to persistence."""

    ciphertext: bytes
    key_id: str


@dataclass(frozen=True)
class RecoveryCode:
    """Pair the one-time display value with its irreversible database digest."""

    client_value: str
    lookup_key: bytes


class AesGcmTotpSecretProtector:
    """Encrypt TOTP seeds while binding ciphertext to its owning account.

    The random nonce is prefixed to the ciphertext because it is not secret. A fixed
    versioned AAD prefix plus the account UUID prevents copying one user's encrypted
    seed to another row. Decryption accepts only the configured key ID; key rotation
    therefore requires an explicit migration rather than an unsafe silent fallback.
    """

    def __init__(self, *, key_id: str, key: bytes) -> None:
        if len(key) != 32:
            raise ValueError("TOTP encryption key must contain exactly 32 bytes")
        self._key_id = key_id
        self._aes_gcm = AESGCM(key)

    def seal(self, user_id: UUID, secret: str) -> ProtectedTotpSecret:
        """Return account-bound AES-GCM ciphertext for one canonical TOTP seed."""
        nonce = secrets.token_bytes(12)
        ciphertext = self._aes_gcm.encrypt(
            nonce,
            secret.encode("ascii"),
            _totp_aad(user_id),
        )
        return ProtectedTotpSecret(ciphertext=nonce + ciphertext, key_id=self._key_id)

    def open(self, user_id: UUID, protected: ProtectedTotpSecret) -> str:
        """Recover a seed or raise one safe failure for key, format, and tag errors."""
        if protected.key_id != self._key_id or len(protected.ciphertext) < 29:
            raise TotpSecretUnavailableError
        nonce, ciphertext = protected.ciphertext[:12], protected.ciphertext[12:]
        try:
            plaintext = self._aes_gcm.decrypt(nonce, ciphertext, _totp_aad(user_id))
            secret = plaintext.decode("ascii")
            _decode_base32(secret)
        except (InvalidTag, UnicodeDecodeError, ValueError, binascii.Error):
            raise TotpSecretUnavailableError from None
        return secret


class RandomTotpSecretIssuer:
    """Issue 160 random bits in the Base32 form expected by authenticator apps."""

    def issue(self) -> str:
        """Return a padding-free uppercase TOTP seed for one pending enrollment."""
        return base64.b32encode(secrets.token_bytes(20)).decode("ascii").rstrip("=")


class TotpVerifier:
    """Verify six-digit SHA-1 TOTP values with one step of clock tolerance."""

    def matching_counter(
        self,
        *,
        secret: str,
        code: str,
        verified_at: datetime,
    ) -> int | None:
        """Return the matching time counter so callers can enforce replay prevention."""
        if len(code) != TOTP_DIGITS or not code.isascii() or not code.isdigit():
            return None
        key = _decode_base32(secret)
        current_counter = int(verified_at.timestamp()) // TOTP_PERIOD_SECONDS
        for offset in range(-TOTP_WINDOW_STEPS, TOTP_WINDOW_STEPS + 1):
            counter = current_counter + offset
            if counter >= 0 and hmac.compare_digest(_totp_value(key, counter), code):
                return counter
        return None


class RandomOpaqueCredentialIssuer:
    """Issue 256-bit login challenges while retaining only their SHA-256 digest."""

    def issue(self) -> OpaqueCredential:
        token_bytes = secrets.token_bytes(32)
        return OpaqueCredential(
            client_value=_base64url(token_bytes),
            lookup_key=hashlib.sha256(token_bytes).digest(),
        )


class Sha256OpaqueCredentialLookupKeyDeriver:
    """Derive a challenge lookup key only from canonical 256-bit Base64URL input."""

    def derive(self, presented: str) -> bytes | None:
        if _OPAQUE_CREDENTIAL_PATTERN.fullmatch(presented) is None:
            return None
        try:
            raw = base64.b64decode(presented + "=", altchars=b"-_", validate=True)
        except (ValueError, binascii.Error):
            return None
        if len(raw) != 32 or _base64url(raw) != presented:
            return None
        return hashlib.sha256(raw).digest()


class RandomRecoveryCodeIssuer:
    """Issue high-entropy human-readable codes and irreversible lookup digests."""

    def issue(self) -> RecoveryCode:
        raw = secrets.token_bytes(16)
        canonical = base64.b32encode(raw).decode("ascii").rstrip("=")
        return RecoveryCode(
            client_value="-".join(canonical[index : index + 4] for index in range(0, 26, 4)),
            lookup_key=hashlib.sha256(raw).digest(),
        )


class Sha256RecoveryCodeLookupKeyDeriver:
    """Normalize a displayed recovery code and return its database lookup digest."""

    def derive(self, presented: str) -> bytes | None:
        canonical = presented.replace("-", "").upper()
        if _RECOVERY_CODE_PATTERN.fullmatch(canonical) is None:
            return None
        try:
            raw = _decode_base32(canonical)
        except (ValueError, binascii.Error):
            return None
        if len(raw) != 16:
            return None
        return hashlib.sha256(raw).digest()


def build_provisioning_uri(*, secret: str, account_email: str) -> str:
    """Build an otpauth URI; clients remain responsible for rendering its QR image."""
    issuer = "Discordia"
    label = quote(f"{issuer}:{account_email}", safe="")
    query = urlencode(
        {
            "secret": secret,
            "issuer": issuer,
            "algorithm": "SHA1",
            "digits": str(TOTP_DIGITS),
            "period": str(TOTP_PERIOD_SECONDS),
        }
    )
    return f"otpauth://totp/{label}?{query}"


def _totp_aad(user_id: UUID) -> bytes:
    return f"discordia-users:totp:v1:{user_id}".encode("ascii")


def _totp_value(key: bytes, counter: int) -> str:
    digest = hmac.new(key, struct.pack(">Q", counter), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    binary = struct.unpack(">I", digest[offset : offset + 4])[0] & 0x7FFFFFFF
    return f"{binary % (10**TOTP_DIGITS):0{TOTP_DIGITS}d}"


def _decode_base32(value: str) -> bytes:
    padding = "=" * (-len(value) % 8)
    return base64.b32decode(value + padding, casefold=False)


def _base64url(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode("ascii")
