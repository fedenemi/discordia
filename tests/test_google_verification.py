from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from jwt.exceptions import PyJWKClientConnectionError

from app.modules.identity.federation.google import GoogleIdentityVerifier
from app.modules.identity.federation.service import (
    FederationUnavailableError,
    InvalidFederatedProofError,
)

CLIENT = "learner.apps.googleusercontent.com"
NONCE = "a" * 64


@pytest.fixture
def signed_proof(rsa_private_key_path):
    key = serialization.load_pem_private_key(rsa_private_key_path.read_bytes(), password=None)
    claims = {
        "iss": "https://accounts.google.com",
        "aud": CLIENT,
        "iat": datetime.now(UTC),
        "exp": datetime.now(UTC) + timedelta(minutes=5),
        "sub": "stable-google-subject",
        "email": "learner@gmail.com",
        "email_verified": True,
        "nonce": NONCE,
        "name": "Learner",
    }

    def sign(**changes):
        return jwt.encode({**claims, **changes}, key, algorithm="RS256", headers={"kid": "test"})

    return sign, key.public_key()


def verifier(monkeypatch, public_key):
    instance = GoogleIdentityVerifier(CLIENT)
    monkeypatch.setattr(
        instance._keys, "get_signing_key_from_jwt", lambda _: SimpleNamespace(key=public_key)
    )
    return instance


async def test_accepts_signed_identity_bound_to_our_audience_and_nonce(monkeypatch, signed_proof):
    sign, public = signed_proof
    identity = await verifier(monkeypatch, public).verify(sign(), NONCE)
    assert identity.subject == "stable-google-subject"
    assert identity.email == "learner@gmail.com"


@pytest.mark.parametrize(
    "changes",
    [
        {"aud": "another-application"},
        {"iss": "https://attacker.example"},
        {"exp": datetime.now(UTC) - timedelta(minutes=1)},
        {"iat": "future"},
        {"nonce": "b" * 64},
        {"email_verified": False},
        {"email_verified": "true"},
        {"sub": ""},
        {"email": "not-an-email"},
        {"nonce": None},
        {"nonce": "é" * 64},
    ],
)
async def test_rejects_invalid_claims_without_exposing_the_proof(
    monkeypatch, signed_proof, changes
):
    sign, public = signed_proof
    # Collection can outlive the clock-skew window; make this future at signing time.
    if changes.get("iat") == "future":
        changes = {**changes, "iat": datetime.now(UTC) + timedelta(minutes=1)}
    with pytest.raises(InvalidFederatedProofError) as error:
        await verifier(monkeypatch, public).verify(sign(**changes), NONCE)
    assert str(error.value) == ""


async def test_bad_signature_is_rejected(monkeypatch, signed_proof):
    sign, public = signed_proof
    parts = sign().split(".")
    parts[2] = ("A" if parts[2][0] != "A" else "B") + parts[2][1:]
    with pytest.raises(InvalidFederatedProofError):
        await verifier(monkeypatch, public).verify(".".join(parts), NONCE)


async def test_google_connection_failure_is_retryable(monkeypatch, signed_proof):
    sign, public = signed_proof
    instance = verifier(monkeypatch, public)

    def unavailable(_):
        raise PyJWKClientConnectionError("provider diagnostics")

    monkeypatch.setattr(instance._keys, "get_signing_key_from_jwt", unavailable)
    with pytest.raises(FederationUnavailableError) as error:
        await instance.verify(sign(), NONCE)
    assert str(error.value) == ""


async def test_empty_client_configuration_disables_google():
    with pytest.raises(FederationUnavailableError):
        await GoogleIdentityVerifier("").verify("unused", NONCE)


@pytest.mark.parametrize(
    ("email", "domain", "authority"),
    [
        ("user@gmail.com", None, True),
        ("user@example.org", "example.org", True),
        ("user@example.org", None, False),
    ],
)
async def test_google_email_verification_does_not_always_prove_current_ownership(
    monkeypatch,
    signed_proof,
    email,
    domain,
    authority,
):
    sign, public = signed_proof
    identity = await verifier(monkeypatch, public).verify(sign(email=email, hd=domain), NONCE)
    assert identity.authoritative_email is authority


async def test_empty_provider_display_name_uses_a_valid_profile_fallback(monkeypatch, signed_proof):
    sign, public = signed_proof
    identity = await verifier(monkeypatch, public).verify(sign(name="\x00 \x00"), NONCE)
    assert identity.display_name == "learner"
