from datetime import UTC, datetime
from uuid import uuid4

import pytest

from app.modules.identity.two_factor.security import (
    AesGcmTotpSecretProtector,
    ProtectedTotpSecret,
    RandomOpaqueCredentialIssuer,
    RandomRecoveryCodeIssuer,
    Sha256OpaqueCredentialLookupKeyDeriver,
    Sha256RecoveryCodeLookupKeyDeriver,
    TotpSecretUnavailableError,
    TotpVerifier,
    build_provisioning_uri,
)


def test_totp_verifier_matches_rfc_vector_and_rejects_outside_window() -> None:
    verifier = TotpVerifier()
    secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"

    assert (
        verifier.matching_counter(
            secret=secret,
            code="287082",
            verified_at=datetime.fromtimestamp(59, tz=UTC),
        )
        == 1
    )
    assert (
        verifier.matching_counter(
            secret=secret,
            code="287082",
            verified_at=datetime.fromtimestamp(150, tz=UTC),
        )
        is None
    )


def test_totp_secret_ciphertext_is_account_bound_and_detects_tampering() -> None:
    owner = uuid4()
    other_user = uuid4()
    protector = AesGcmTotpSecretProtector(key_id="key-v1", key=bytes(range(32)))
    protected = protector.seal(owner, "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ")

    assert b"GEZDGNBV" not in protected.ciphertext
    assert protector.open(owner, protected) == "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"
    with pytest.raises(TotpSecretUnavailableError):
        protector.open(other_user, protected)
    with pytest.raises(TotpSecretUnavailableError):
        protector.open(
            owner,
            ProtectedTotpSecret(
                ciphertext=protected.ciphertext[:-1] + bytes([protected.ciphertext[-1] ^ 1]),
                key_id=protected.key_id,
            ),
        )


def test_challenge_issuer_and_deriver_round_trip_without_storing_bearer() -> None:
    issued = RandomOpaqueCredentialIssuer().issue()

    assert len(issued.client_value) == 43
    assert issued.client_value.encode() not in issued.lookup_key
    assert Sha256OpaqueCredentialLookupKeyDeriver().derive(issued.client_value) == (
        issued.lookup_key
    )
    assert Sha256OpaqueCredentialLookupKeyDeriver().derive(issued.client_value + "=") is None


def test_recovery_code_is_human_readable_and_hashes_canonical_input() -> None:
    issued = RandomRecoveryCodeIssuer().issue()
    deriver = Sha256RecoveryCodeLookupKeyDeriver()

    assert "-" in issued.client_value
    assert deriver.derive(issued.client_value.lower()) == issued.lookup_key
    assert deriver.derive(issued.client_value.replace("-", "")) == issued.lookup_key
    assert deriver.derive("not-a-recovery-code") is None


def test_provisioning_uri_uses_standard_parameters_and_escapes_account_label() -> None:
    uri = build_provisioning_uri(
        secret="GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ",
        account_email="person+mobile@example.test",
    )

    assert uri.startswith("otpauth://totp/Discordia%3Aperson%2Bmobile%40example.test?")
    assert "secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ" in uri
    assert "issuer=Discordia" in uri
    assert "algorithm=SHA1" in uri
    assert "digits=6" in uri
    assert "period=30" in uri
