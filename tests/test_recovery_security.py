import base64
import hashlib
import json
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from app.modules.identity.recovery.security import (
    AesGcmRecoveryEnvelopeSealer,
    RandomRecoveryCredentialIssuer,
    Sha256RecoveryTokenLookupKeyDeriver,
)
from app.modules.identity.recovery.service import RecoveryEnvelopeCommand


def test_recovery_credential_has_canonical_256_bit_bearer_and_hash() -> None:
    credential = RandomRecoveryCredentialIssuer().issue()
    raw_token = base64.urlsafe_b64decode(credential.client_value + "=")

    assert len(credential.client_value) == 43
    assert len(raw_token) == 32
    assert credential.lookup_key == hashlib.sha256(raw_token).digest()


def test_recovery_lookup_deriver_accepts_only_canonical_256_bit_bearer() -> None:
    raw_token = bytes(range(32))
    token = base64.urlsafe_b64encode(raw_token).rstrip(b"=").decode()
    deriver = Sha256RecoveryTokenLookupKeyDeriver()

    assert deriver.derive(token) == hashlib.sha256(raw_token).digest()
    assert deriver.derive(token + "=") is None
    assert deriver.derive(token[:-1]) is None
    assert deriver.derive("!" * 43) is None


def test_recovery_envelope_matches_notifications_aes_gcm_contract(monkeypatch) -> None:
    key = bytes(range(32))
    nonce = bytes(range(1, 13))
    monkeypatch.setattr(
        "app.modules.identity.recovery.security.secrets.token_bytes",
        lambda size: nonce if size == 12 else None,
    )
    command = RecoveryEnvelopeCommand(
        event_id=UUID("00000000-0000-0000-0000-000000000201"),
        user_id=UUID("00000000-0000-0000-0000-000000000202"),
        reset_id=UUID("00000000-0000-0000-0000-000000000203"),
        expires_at=datetime(2026, 9, 15, 13, 0, 0, 123456, tzinfo=UTC),
        recipient_email="learner@example.com",
        reset_token="CQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQk",
    )

    envelope = AesGcmRecoveryEnvelopeSealer(key_id="recovery-key-v1", key=key).seal(command)

    associated_data = (
        b"users.password_recovery_requested.v1\n"
        b"00000000-0000-0000-0000-000000000201\n"
        b"00000000-0000-0000-0000-000000000202\n"
        b"00000000-0000-0000-0000-000000000203\n"
        b"1789477200\n123456000"
    )
    plaintext = AESGCM(key).decrypt(nonce, envelope.ciphertext, associated_data)
    assert json.loads(plaintext) == {
        "recipient_email": "learner@example.com",
        "reset_token": command.reset_token,
    }
    assert envelope.version == 1
    assert envelope.key_id == "recovery-key-v1"
    assert envelope.nonce == "AQIDBAUGBwgJCgsM"
    fixture = json.loads(
        (Path(__file__).parent / "fixtures/password_recovery_requested_v1.json").read_text()
    )
    assert (
        base64.urlsafe_b64encode(envelope.ciphertext).rstrip(b"=").decode()
        == fixture["event"]["payload"]["protected_envelope"]["ciphertext"]
    )
    assert b"learner@example.com" not in envelope.ciphertext
    assert command.reset_token.encode() not in envelope.ciphertext
