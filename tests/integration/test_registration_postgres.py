import asyncio
import base64
import hashlib
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import jwt
import pytest
from cryptography.hazmat.primitives.serialization import load_pem_private_key
from fastapi.testclient import TestClient
from pwdlib import PasswordHash
from sqlalchemy import delete, func, insert, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker

from app.core.factory import create_app
from app.modules.identity.accounts.registration import (
    EmailAlreadyRegisteredError,
    RegistrationCommand,
    RegistrationService,
)
from app.modules.identity.accounts.repository import SqlAlchemyRegistrationRepository
from app.modules.identity.models import Profile, User
from app.modules.identity.models import Session as LoginSession
from app.modules.identity.security import (
    Argon2PasswordProcessor,
    RandomRefreshCredentialIssuer,
    RsaAccessTokenIssuer,
)
from app.modules.identity.sessions.login import RefreshCredential
from tests.conftest import IntegrationDatabase


def _registration_service(
    engine: AsyncEngine,
    private_key_path: Path,
    *,
    refresh_issuer=None,
) -> RegistrationService:
    return RegistrationService(
        repository=SqlAlchemyRegistrationRepository(
            async_sessionmaker(engine, expire_on_commit=False)
        ),
        password_hasher=Argon2PasswordProcessor(max_concurrency=2),
        refresh_credential_issuer=refresh_issuer or RandomRefreshCredentialIssuer(),
        access_token_issuer=RsaAccessTokenIssuer.from_private_key_path(
            private_key_path,
            key_id="integration-key-1",
            issuer="discordia-users",
            audience="discordia-api",
            ttl_seconds=900,
        ),
        session_ttl_seconds=604800,
    )


async def _delete_registration(engine: AsyncEngine, user_id) -> None:
    async with engine.begin() as connection:
        await connection.execute(delete(LoginSession).where(LoginSession.user_id == user_id))
        await connection.execute(delete(Profile).where(Profile.user_id == user_id))
        await connection.execute(delete(User).where(User.id == user_id))


@pytest.mark.integration
async def test_registration_persists_argon2_account_profile_and_hashed_session(
    runtime_engine: AsyncEngine,
    rsa_private_key_path: Path,
) -> None:
    password = "CorrectPassword1"
    email = f"{uuid4()}@example.com"
    service = _registration_service(runtime_engine, rsa_private_key_path)

    established = await service.register(
        RegistrationCommand("  Learning User  ", email.upper(), password)
    )
    try:
        async with runtime_engine.connect() as connection:
            stored = (
                await connection.execute(
                    select(
                        User.email,
                        User.password_hash,
                        User.status,
                        User.security_version,
                        Profile.display_name,
                        LoginSession.refresh_token_hash,
                        LoginSession.expires_at,
                    )
                    .join(Profile, Profile.user_id == User.id)
                    .join(LoginSession, LoginSession.user_id == User.id)
                    .where(User.id == established.user_id)
                )
            ).one()
        refresh_bytes = base64.urlsafe_b64decode(established.refresh_token + "=")
        assert stored.email == email
        assert stored.display_name == "Learning User"
        assert stored.status == "active"
        assert stored.security_version == 1
        assert stored.password_hash.startswith("$argon2id$")
        assert stored.password_hash != password
        assert PasswordHash.recommended().verify(password, stored.password_hash)
        assert stored.refresh_token_hash == hashlib.sha256(refresh_bytes).digest()
        assert stored.expires_at == established.session_expires_at

        private_key = load_pem_private_key(rsa_private_key_path.read_bytes(), password=None)
        claims = jwt.decode(
            established.access_token,
            private_key.public_key(),
            algorithms=["RS256"],
            audience="discordia-api",
            issuer="discordia-users",
        )
        assert claims["sub"] == str(established.user_id)
        assert claims["sid"] == str(established.session_id)
        assert claims["sv"] == 1
    finally:
        await _delete_registration(runtime_engine, established.user_id)


@pytest.mark.integration
async def test_real_http_registration_commits_before_returning_session(
    integration_database: IntegrationDatabase,
    runtime_engine: AsyncEngine,
) -> None:
    email = f"{uuid4()}@example.com"
    application = create_app(integration_database.runtime)

    with TestClient(application) as client:
        response = client.post(
            "/api/v1/users",
            json={
                "display_name": "HTTP User",
                "email": email,
                "password": "CorrectPassword1",
                "refresh_token_delivery": "body",
            },
        )
        duplicate_response = client.post(
            "/api/v1/users",
            json={
                "display_name": "Duplicate User",
                "email": email.upper(),
                "password": "AnotherPassword2",
                "refresh_token_delivery": "body",
            },
        )

    assert response.status_code == 201
    assert response.headers["cache-control"] == "no-store"
    assert duplicate_response.status_code == 409
    assert duplicate_response.json()["code"] == "email_in_use"
    user_id = UUID(response.json()["identity"]["user_id"])
    session_id = UUID(response.json()["identity"]["session_id"])
    try:
        async with runtime_engine.connect() as connection:
            persisted = (
                await connection.execute(
                    select(User.id, Profile.user_id, LoginSession.id)
                    .join(Profile, Profile.user_id == User.id)
                    .join(LoginSession, LoginSession.user_id == User.id)
                    .where(User.email == email)
                )
            ).one()
        assert persisted == (user_id, user_id, session_id)
    finally:
        await _delete_registration(runtime_engine, user_id)


@pytest.mark.integration
async def test_lost_registration_response_can_be_recovered_by_login_without_duplicate_account(
    integration_database: IntegrationDatabase,
    runtime_engine: AsyncEngine,
) -> None:
    email = f"{uuid4()}@example.com"
    password = "CorrectPassword1"
    application = create_app(integration_database.runtime)

    with TestClient(application) as client:
        registration_response = client.post(
            "/api/v1/users",
            json={
                "display_name": "Recoverable User",
                "email": email,
                "password": password,
                "refresh_token_delivery": "body",
            },
        )
        recovery_response = client.post(
            "/api/v1/users/sessions",
            json={
                "email": email,
                "password": password,
                "refresh_token_delivery": "body",
            },
        )

    assert registration_response.status_code == 201
    assert recovery_response.status_code == 201
    initial_session = registration_response.json()
    recovered_session = recovery_response.json()
    user_id = UUID(recovered_session["identity"]["user_id"])
    initial_session_id = initial_session["identity"]["session_id"]
    recovered_session_id = recovered_session["identity"]["session_id"]
    try:
        assert recovered_session["identity"]["user_id"] == initial_session["identity"]["user_id"]
        assert recovered_session_id != initial_session_id
        assert recovered_session["access_token"] != initial_session["access_token"]
        assert recovered_session["refresh_token"] != initial_session["refresh_token"]

        recovered_refresh_hash = hashlib.sha256(
            base64.urlsafe_b64decode(recovered_session["refresh_token"] + "=")
        ).digest()
        initial_refresh_hash = hashlib.sha256(
            base64.urlsafe_b64decode(initial_session["refresh_token"] + "=")
        ).digest()
        async with runtime_engine.connect() as connection:
            counts = (
                await connection.execute(
                    select(
                        func.count(func.distinct(User.id)),
                        func.count(func.distinct(Profile.user_id)),
                        func.count(func.distinct(LoginSession.id)),
                    )
                    .select_from(User)
                    .join(Profile, Profile.user_id == User.id)
                    .join(LoginSession, LoginSession.user_id == User.id)
                    .where(User.email == email)
                )
            ).one()
            stored_refresh_hashes = set(
                (
                    await connection.scalars(
                        select(LoginSession.refresh_token_hash).where(
                            LoginSession.user_id == user_id
                        )
                    )
                ).all()
            )

        assert counts == (1, 1, 2)
        assert stored_refresh_hashes == {initial_refresh_hash, recovered_refresh_hash}
    finally:
        await _delete_registration(runtime_engine, user_id)


@pytest.mark.integration
@pytest.mark.parametrize(
    ("payload_changes", "expected_code"),
    [
        ({"email": "not-an-email"}, "invalid_email"),
        ({"password": "weak"}, "weak_password"),
        ({"password": "x" * 129}, "invalid_request"),
    ],
)
async def test_real_http_registration_preserves_422_contracts(
    integration_database: IntegrationDatabase,
    payload_changes: dict[str, str],
    expected_code: str,
) -> None:
    payload = {
        "display_name": "Invalid User",
        "email": f"{uuid4()}@example.com",
        "password": "CorrectPassword1",
        "refresh_token_delivery": "body",
    }
    payload.update(payload_changes)

    with TestClient(create_app(integration_database.runtime)) as client:
        response = client.post("/api/v1/users", json=payload)

    assert response.status_code == 422
    assert response.json()["code"] == expected_code
    assert response.headers["cache-control"] == "no-store"


@pytest.mark.integration
async def test_only_one_concurrent_duplicate_registration_commits(
    runtime_engine: AsyncEngine,
    rsa_private_key_path: Path,
) -> None:
    email = f"{uuid4()}@example.com"
    service = _registration_service(runtime_engine, rsa_private_key_path)

    async def attempt(candidate_email: str):
        try:
            return await service.register(
                RegistrationCommand("Concurrent User", candidate_email, "CorrectPassword1")
            )
        except EmailAlreadyRegisteredError as error:
            return error

    results = await asyncio.gather(attempt(email.upper()), attempt(f"  {email}  "))
    winners = [result for result in results if not isinstance(result, Exception)]
    failures = [result for result in results if isinstance(result, EmailAlreadyRegisteredError)]
    assert len(winners) == 1
    assert len(failures) == 1
    winner = winners[0]
    try:
        async with runtime_engine.connect() as connection:
            counts = (
                await connection.execute(
                    select(
                        func.count(func.distinct(User.id)),
                        func.count(func.distinct(Profile.user_id)),
                        func.count(func.distinct(LoginSession.id)),
                    )
                    .select_from(User)
                    .join(Profile, Profile.user_id == User.id)
                    .join(LoginSession, LoginSession.user_id == User.id)
                    .where(User.email == email)
                )
            ).one()
        assert counts == (1, 1, 1)
    finally:
        await _delete_registration(runtime_engine, winner.user_id)


class FixedRefreshCredentialIssuer:
    def issue(self) -> RefreshCredential:
        return RefreshCredential(client_value="fixed-token", lookup_key=b"f" * 32)


@pytest.mark.integration
async def test_session_insert_failure_rolls_back_account_and_profile(
    runtime_engine: AsyncEngine,
    rsa_private_key_path: Path,
) -> None:
    existing_user_id = uuid4()
    now = datetime.now(UTC)
    email = f"{uuid4()}@example.com"
    async with runtime_engine.begin() as connection:
        await connection.execute(
            insert(User).values(
                id=existing_user_id,
                email=f"{existing_user_id}@example.com",
                password_hash="encoded-password-hash",
            )
        )
        await connection.execute(
            insert(LoginSession).values(
                id=uuid4(),
                user_id=existing_user_id,
                refresh_token_hash=b"f" * 32,
                created_at=now,
                expires_at=now + timedelta(days=1),
            )
        )
    service = _registration_service(
        runtime_engine,
        rsa_private_key_path,
        refresh_issuer=FixedRefreshCredentialIssuer(),
    )

    try:
        with pytest.raises(IntegrityError):
            await service.register(RegistrationCommand("Rollback User", email, "CorrectPassword1"))

        async with runtime_engine.connect() as connection:
            assert await connection.scalar(select(User.id).where(User.email == email)) is None
            assert (
                await connection.scalar(
                    select(Profile.user_id).join(User).where(User.email == email)
                )
                is None
            )
    finally:
        await _delete_registration(runtime_engine, existing_user_id)
