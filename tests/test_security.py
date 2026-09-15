import asyncio
import base64
import hashlib
import threading
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives.serialization import load_pem_private_key

from app.modules.identity.security import (
    Argon2PasswordProcessor,
    RandomRefreshCredentialIssuer,
    RsaAccessTokenIssuer,
    Sha256RefreshTokenLookupKeyDeriver,
)


async def test_password_verifier_uses_argon2_and_hides_the_dummy_result() -> None:
    verifier = Argon2PasswordProcessor(max_concurrency=2)
    encoded = (
        "$argon2id$v=19$m=65536,t=3,p=4$QbbcqKRjjswl7QImrYxfcQ$"
        "pl17vSX0dojDWD21Z2j5ld5s9s5ZS/g/2fJEBjjPG1Q"
    )

    assert await verifier.verify("not-a-user-password", encoded) is True
    assert await verifier.verify("not-a-user-password", None) is False
    assert await verifier.verify("wrong-password", encoded) is False


async def test_password_processor_offloads_and_jointly_bounds_hash_and_verify(monkeypatch) -> None:
    processor = Argon2PasswordProcessor(max_concurrency=2)
    caller_thread = threading.get_ident()
    release = threading.Event()
    two_started = threading.Event()
    lock = threading.Lock()
    active = 0
    maximum_active = 0
    worker_threads: set[int] = set()

    def blocking_work():
        nonlocal active, maximum_active
        with lock:
            active += 1
            maximum_active = max(maximum_active, active)
            worker_threads.add(threading.get_ident())
            if active == 2:
                two_started.set()
        release.wait(timeout=2)
        with lock:
            active -= 1

    def blocking_verify(_password: str, _encoded_hash: str) -> bool:
        blocking_work()
        return True

    def blocking_hash(_password: str) -> str:
        blocking_work()
        return "encoded"

    monkeypatch.setattr(processor._password_hash, "verify", blocking_verify)
    monkeypatch.setattr(processor._password_hash, "hash", blocking_hash)
    tasks = [
        asyncio.create_task(processor.verify("password", "encoded")),
        asyncio.create_task(processor.hash("password")),
        asyncio.create_task(processor.verify("password", "encoded")),
    ]
    try:
        assert await asyncio.to_thread(two_started.wait, 1)
        assert maximum_active == 2
        assert caller_thread not in worker_threads
    finally:
        release.set()
    assert await asyncio.gather(*tasks) == [True, "encoded", True]


async def test_password_processor_creates_an_argon2id_hash() -> None:
    processor = Argon2PasswordProcessor(max_concurrency=2)

    encoded = await processor.hash("CorrectPassword1")

    assert encoded.startswith("$argon2id$")
    assert encoded != "CorrectPassword1"
    assert await processor.verify("CorrectPassword1", encoded) is True


def test_refresh_token_contains_256_random_bits_and_hashes_only_raw_material() -> None:
    refresh_credential = RandomRefreshCredentialIssuer().issue()
    token_bytes = base64.urlsafe_b64decode(refresh_credential.client_value + "=")

    assert len(token_bytes) == 32
    assert len(refresh_credential.lookup_key) == 32
    assert refresh_credential.lookup_key == hashlib.sha256(token_bytes).digest()
    assert refresh_credential.client_value.encode() not in refresh_credential.lookup_key


def test_refresh_token_lookup_key_accepts_only_issued_canonical_tokens() -> None:
    refresh_credential = RandomRefreshCredentialIssuer().issue()
    lookup_key_deriver = Sha256RefreshTokenLookupKeyDeriver()

    assert (
        lookup_key_deriver.derive(refresh_credential.client_value) == refresh_credential.lookup_key
    )
    assert lookup_key_deriver.derive(refresh_credential.client_value + "=") is None
    assert lookup_key_deriver.derive("not-a-refresh-token") is None


def test_access_token_uses_rs256_and_the_minimal_identity_claims(
    rsa_private_key_path: Path,
) -> None:
    issuer = RsaAccessTokenIssuer.from_private_key_path(
        rsa_private_key_path,
        key_id="test-key-1",
        issuer="discordia-users",
        audience="discordia-api",
        ttl_seconds=900,
    )
    issued_at = datetime(2026, 9, 10, 12, 0, tzinfo=UTC)
    user_id = UUID("00000000-0000-4000-8000-000000000001")
    session_id = UUID("00000000-0000-4000-8000-000000000002")

    token, expires_at = issuer.issue(
        user_id=user_id,
        session_id=session_id,
        security_version=3,
        issued_at=issued_at,
    )

    private_key = load_pem_private_key(rsa_private_key_path.read_bytes(), password=None)
    claims = jwt.decode(
        token,
        private_key.public_key(),
        algorithms=["RS256"],
        audience="discordia-api",
        issuer="discordia-users",
        options={"verify_exp": False, "verify_nbf": False},
    )
    assert jwt.get_unverified_header(token) == {
        "alg": "RS256",
        "kid": "test-key-1",
        "typ": "JWT",
    }
    assert set(claims) == {"iss", "aud", "sub", "sid", "sv", "iat", "nbf", "exp"}
    assert claims["sub"] == str(user_id)
    assert claims["sid"] == str(session_id)
    assert claims["sv"] == 3
    assert expires_at == issued_at + timedelta(minutes=15)


def test_access_token_rejects_the_wrong_audience(rsa_private_key_path: Path) -> None:
    issuer = RsaAccessTokenIssuer.from_private_key_path(
        rsa_private_key_path,
        key_id="test-key-1",
        issuer="discordia-users",
        audience="discordia-api",
        ttl_seconds=900,
    )
    token, _ = issuer.issue(
        user_id=UUID("00000000-0000-4000-8000-000000000001"),
        session_id=UUID("00000000-0000-4000-8000-000000000002"),
        security_version=1,
        issued_at=datetime.now(UTC),
    )
    private_key = load_pem_private_key(rsa_private_key_path.read_bytes(), password=None)

    with pytest.raises(jwt.InvalidAudienceError):
        jwt.decode(
            token,
            private_key.public_key(),
            algorithms=["RS256"],
            audience="different-audience",
            issuer="discordia-users",
        )


def test_access_token_rejects_tampering_and_the_wrong_issuer(
    rsa_private_key_path: Path,
) -> None:
    issuer = RsaAccessTokenIssuer.from_private_key_path(
        rsa_private_key_path,
        key_id="test-key-1",
        issuer="discordia-users",
        audience="discordia-api",
        ttl_seconds=900,
    )
    token, _ = issuer.issue(
        user_id=UUID("00000000-0000-4000-8000-000000000001"),
        session_id=UUID("00000000-0000-4000-8000-000000000002"),
        security_version=1,
        issued_at=datetime.now(UTC),
    )
    private_key = load_pem_private_key(rsa_private_key_path.read_bytes(), password=None)
    header, payload, signature = token.split(".")
    replacement = "A" if signature[0] != "A" else "B"
    tampered = ".".join((header, payload, replacement + signature[1:]))

    with pytest.raises(jwt.InvalidSignatureError):
        jwt.decode(
            tampered,
            private_key.public_key(),
            algorithms=["RS256"],
            audience="discordia-api",
            issuer="discordia-users",
        )
    with pytest.raises(jwt.InvalidIssuerError):
        jwt.decode(
            token,
            private_key.public_key(),
            algorithms=["RS256"],
            audience="discordia-api",
            issuer="different-issuer",
        )


def test_access_token_expires_after_fifteen_minutes(rsa_private_key_path: Path) -> None:
    issuer = RsaAccessTokenIssuer.from_private_key_path(
        rsa_private_key_path,
        key_id="test-key-1",
        issuer="discordia-users",
        audience="discordia-api",
        ttl_seconds=900,
    )
    token, _ = issuer.issue(
        user_id=UUID("00000000-0000-4000-8000-000000000001"),
        session_id=UUID("00000000-0000-4000-8000-000000000002"),
        security_version=1,
        issued_at=datetime.now(UTC) - timedelta(minutes=16),
    )
    private_key = load_pem_private_key(rsa_private_key_path.read_bytes(), password=None)

    with pytest.raises(jwt.ExpiredSignatureError):
        jwt.decode(
            token,
            private_key.public_key(),
            algorithms=["RS256"],
            audience="discordia-api",
            issuer="discordia-users",
        )


def test_access_token_expiry_is_capped_by_its_session(rsa_private_key_path: Path) -> None:
    issuer = RsaAccessTokenIssuer.from_private_key_path(
        rsa_private_key_path,
        key_id="test-key-1",
        issuer="discordia-users",
        audience="discordia-api",
        ttl_seconds=900,
    )
    issued_at = datetime.now(UTC)
    session_expires_at = issued_at + timedelta(minutes=2)

    token, expires_at = issuer.issue(
        user_id=UUID("00000000-0000-4000-8000-000000000001"),
        session_id=UUID("00000000-0000-4000-8000-000000000002"),
        security_version=1,
        issued_at=issued_at,
        expires_no_later_than=session_expires_at,
    )

    assert expires_at == session_expires_at
    assert jwt.decode(token, options={"verify_signature": False})["exp"] == int(
        session_expires_at.timestamp()
    )


def test_access_token_issuer_rejects_rsa_keys_smaller_than_2048_bits() -> None:
    with pytest.raises(ValueError, match="at least 2048 bits"):
        RsaAccessTokenIssuer(
            private_key=rsa.generate_private_key(public_exponent=65537, key_size=1024),
            key_id="small-key",
            issuer="discordia-users",
            audience="discordia-api",
            ttl_seconds=900,
        )
