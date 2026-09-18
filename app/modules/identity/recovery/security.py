"""Implement password-recovery credential issuance and protected delivery sealing.

The reset bearer is generated from operating-system randomness and only its SHA-256
lookup key is returned for persistence. Recipient and bearer plaintext are serialized
briefly in memory, authenticated against immutable event metadata, and encrypted with
the dedicated AES-256-GCM key shared with Notifications.
"""

import base64
import binascii
import hashlib
import json
import re
import secrets

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from app.modules.identity.recovery.service import (
    RECOVERY_ENVELOPE_VERSION,
    RECOVERY_EVENT_TYPE,
    ProtectedRecoveryEnvelope,
    RecoveryCredential,
    RecoveryEnvelopeCommand,
)

_RECOVERY_TOKEN_PATTERN = re.compile(r"^[A-Za-z0-9_-]{43}$")


class RandomRecoveryCredentialIssuer:
    """Create canonical 256-bit recovery bearers and database-safe lookup hashes."""

    def issue(self) -> RecoveryCredential:
        """Use the same raw entropy for the client value and its SHA-256 lookup key."""
        token_bytes = secrets.token_bytes(32)
        return RecoveryCredential(
            client_value=_base64url(token_bytes),
            lookup_key=hashlib.sha256(token_bytes).digest(),
        )


class Sha256RecoveryTokenLookupKeyDeriver:
    """Build a lookup hash only from a canonical 256-bit recovery bearer."""

    def derive(self, presented_token: str) -> bytes | None:
        """Reject noncanonical Base64URL before hashing the raw token bytes."""
        if _RECOVERY_TOKEN_PATTERN.fullmatch(presented_token) is None:
            return None
        try:
            token_bytes = base64.b64decode(
                presented_token + "=",
                altchars=b"-_",
                validate=True,
            )
        except (ValueError, binascii.Error):
            return None
        if len(token_bytes) != 32:
            return None
        return hashlib.sha256(token_bytes).digest()


class AesGcmRecoveryEnvelopeSealer:
    """Produce the version-one protected envelope consumed by Notifications.

    Notifications must recover the recipient and reset bearer to build the email, so a
    one-way hash is insufficient; plaintext storage would expose personal data and a
    temporary password to database and broker tooling. AES-256-GCM encrypts both values
    and authenticates immutable routing metadata, preventing ciphertext from being
    transplanted to a different event, user, reset, or expiry.
    """

    def __init__(self, *, key_id: str, key: bytes) -> None:
        """Retain validated dedicated key material for process-local encryption only."""
        if len(key) != 32:
            raise ValueError("recovery envelope key must contain exactly 32 bytes")
        self._key_id = key_id
        self._aes_gcm = AESGCM(key)

    def seal(self, command: RecoveryEnvelopeCommand) -> ProtectedRecoveryEnvelope:
        """Encrypt recipient and bearer while binding every immutable routing field."""
        nonce = secrets.token_bytes(12)
        plaintext = json.dumps(
            {
                "recipient_email": command.recipient_email,
                "reset_token": command.reset_token,
            },
            ensure_ascii=True,
            separators=(",", ":"),
        ).encode("utf-8")
        ciphertext = self._aes_gcm.encrypt(nonce, plaintext, _authenticated_data(command))
        return ProtectedRecoveryEnvelope(
            version=RECOVERY_ENVELOPE_VERSION,
            key_id=self._key_id,
            nonce=_base64url(nonce),
            ciphertext=ciphertext,
        )


def _authenticated_data(command: RecoveryEnvelopeCommand) -> bytes:
    """Serialize the cross-language AAD as UTF-8 lines without a trailing newline."""
    fields = (
        RECOVERY_EVENT_TYPE,
        str(command.event_id),
        str(command.user_id),
        str(command.reset_id),
        str(int(command.expires_at.timestamp())),
        str(command.expires_at.microsecond * 1_000),
    )
    return "\n".join(fields).encode("utf-8")


def _base64url(value: bytes) -> str:
    """Encode canonical URL-safe Base64 without padding."""
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode("ascii")
