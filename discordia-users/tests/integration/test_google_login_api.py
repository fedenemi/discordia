import asyncio
import base64
import hashlib
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import UUID, uuid4

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient
from jwt.exceptions import PyJWKClientConnectionError
from pwdlib import PasswordHash
from sqlalchemy import delete, insert, select, update

from app.core.config import GoogleSettings
from app.core.factory import create_app
from app.modules.identity.models import (
    FederatedIdentity,
    IdentityOutbox,
    PasswordResetToken,
    Profile,
    Session,
    User,
)

pytestmark = pytest.mark.integration
BASE = "/api/v1/users/sessions/federated/google"
CLIENT_ID = "learner.apps.googleusercontent.com"
PASSWORD = "CorrectPassword1"


def app_client(integration_database, settings, monkeypatch):
    config = integration_database.runtime.model_copy(
        update={
            "auth": settings.auth,
            "google": GoogleSettings(client_id=CLIENT_ID),
        }
    )
    app = create_app(config)
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    client = TestClient(app)
    client.__enter__()
    monkeypatch.setattr(
        app.state.google_login_service._verifier._keys,
        "get_signing_key_from_jwt",
        lambda _: SimpleNamespace(key=key.public_key()),
    )
    return app, client, key


def proof(key, nonce, email, subject):
    return jwt.encode(
        {
            "iss": "https://accounts.google.com",
            "aud": CLIENT_ID,
            "iat": datetime.now(UTC),
            "exp": datetime.now(UTC) + timedelta(minutes=5),
            "sub": subject,
            "nonce": nonce,
            "email": email,
            "email_verified": True,
            "name": "Learner",
        },
        key,
        algorithm="RS256",
        headers={"kid": "google-test"},
    )


def attempt(client, key, email, subject):
    challenge = client.post(f"{BASE}/challenges", json={})
    assert challenge.status_code == 201
    data = challenge.json()
    return {
        "challenge": data["challenge"],
        "id_token": proof(key, data["nonce"], email, subject),
        "refresh_token_delivery": "body",
    }


async def cleanup(engine, user_id):
    async with engine.begin() as db:
        for model in (FederatedIdentity, IdentityOutbox, PasswordResetToken, Session, Profile):
            await db.execute(delete(model).where(model.user_id == user_id))
        await db.execute(delete(User).where(User.id == user_id))


async def test_new_google_account_uses_normal_refresh_logout_and_password_recovery(
    integration_database,
    settings,
    monkeypatch,
    runtime_engine,
    migration_engine,
):
    _, client, key = app_client(integration_database, settings, monkeypatch)
    subject, email = str(uuid4()), f"{uuid4()}@gmail.com"
    user_id = None
    try:
        submitted = attempt(client, key, email, subject)
        response = client.post(BASE, json=submitted)
        assert response.status_code == 201
        data = response.json()
        assert response.headers["cache-control"] == "no-store"
        user_id = UUID(data["identity"]["user_id"])
        assert data["user"] == {"email": email, "display_name": "Learner"}
        assert client.post(BASE, json=submitted).status_code == 401
        async with runtime_engine.connect() as db:
            assert await db.scalar(select(User.password_hash).where(User.id == user_id)) is None
            digest = await db.scalar(
                select(Session.refresh_token_hash).where(Session.user_id == user_id)
            )
        assert (
            digest == hashlib.sha256(base64.urlsafe_b64decode(data["refresh_token"] + "=")).digest()
        )
        assert (
            client.post(
                "/api/v1/users/sessions",
                json={
                    "email": email,
                    "password": PASSWORD,
                    "refresh_token_delivery": "body",
                },
            ).status_code
            == 401
        )
        changed = client.post(BASE, json=attempt(client, key, f"{uuid4()}@gmail.com", subject))
        assert changed.status_code == 201
        assert changed.json()["identity"]["user_id"] == str(user_id)
        assert changed.json()["user"]["email"] == email
        refreshed = client.post(
            "/api/v1/users/sessions/refresh", json={"refresh_token": data["refresh_token"]}
        )
        assert refreshed.status_code == 200
        assert refreshed.json()["identity"] == data["identity"]
        assert refreshed.json()["session_expires_at"] == data["session_expires_at"]
        assert (
            client.request(
                "DELETE",
                "/api/v1/users/sessions/current",
                json={"refresh_token": refreshed.json()["refresh_token"]},
            ).status_code
            == 204
        )
        assert (
            client.post(
                "/api/v1/users/sessions/refresh",
                json={"refresh_token": refreshed.json()["refresh_token"]},
            ).status_code
            == 401
        )
        raw = b"r" * 32
        reset_id = uuid4()
        async with runtime_engine.begin() as db:
            await db.execute(
                insert(PasswordResetToken).values(
                    id=reset_id,
                    user_id=user_id,
                    token_hash=hashlib.sha256(raw).digest(),
                )
            )
        reset = client.post(
            "/api/v1/users/password-resets",
            json={
                "reset_id": str(reset_id),
                "token": base64.urlsafe_b64encode(raw).rstrip(b"=").decode(),
                "new_password": PASSWORD,
                "new_password_confirmation": PASSWORD,
            },
        )
        assert reset.status_code == 204
        assert (
            client.post(
                "/api/v1/users/sessions/refresh",
                json={"refresh_token": changed.json()["refresh_token"]},
            ).status_code
            == 401
        )
        assert (
            client.post(
                "/api/v1/users/sessions",
                json={
                    "email": email,
                    "password": PASSWORD,
                    "refresh_token_delivery": "body",
                },
            ).status_code
            == 201
        )
    finally:
        client.__exit__(None, None, None)
        if user_id:
            await cleanup(migration_engine, user_id)


async def test_existing_account_requires_password_once_and_never_links_by_email_alone(
    integration_database,
    settings,
    monkeypatch,
    runtime_engine,
    migration_engine,
):
    _, client, key = app_client(integration_database, settings, monkeypatch)
    user_id, subject = uuid4(), str(uuid4())
    email = f"{uuid4()}@gmail.com"
    async with runtime_engine.begin() as db:
        await db.execute(
            insert(User).values(
                id=user_id, email=email, password_hash=PasswordHash.recommended().hash(PASSWORD)
            )
        )
        await db.execute(insert(Profile).values(user_id=user_id, display_name="Existing"))
    try:
        submitted = attempt(client, key, email, subject)
        assert client.post(BASE, json=submitted).json()["code"] == "federated_link_required"
        assert client.post(BASE, json={**submitted, "link_password": "wrong"}).status_code == 401
        response = client.post(BASE, json={**submitted, "link_password": PASSWORD})
        assert response.status_code == 201
        assert response.json()["identity"]["user_id"] == str(user_id)
        assert response.json()["user"]["display_name"] == "Existing"
        assert client.post(BASE, json=attempt(client, key, email, subject)).status_code == 201
        competing = attempt(client, key, email, str(uuid4()))
        assert client.post(BASE, json={**competing, "link_password": PASSWORD}).status_code == 401
        async with runtime_engine.connect() as db:
            assert (
                await db.scalar(
                    select(FederatedIdentity.subject).where(FederatedIdentity.user_id == user_id)
                )
                == subject
            )
        async with runtime_engine.begin() as db:
            await db.execute(update(User).where(User.id == user_id).values(status="suspended"))
        assert client.post(BASE, json=attempt(client, key, email, subject)).status_code == 401
    finally:
        client.__exit__(None, None, None)
        await cleanup(migration_engine, user_id)


async def test_simultaneous_proof_reuse_has_one_winner(
    integration_database,
    settings,
    monkeypatch,
    migration_engine,
):
    _, client, key = app_client(integration_database, settings, monkeypatch)
    email, subject = f"{uuid4()}@gmail.com", str(uuid4())
    user_id = None
    try:
        seeded = client.post(BASE, json=attempt(client, key, email, subject))
        assert seeded.status_code == 201
        user_id = UUID(seeded.json()["identity"]["user_id"])
        submitted = attempt(client, key, email, subject)
        with ThreadPoolExecutor(max_workers=2) as executor:
            results = list(
                executor.map(lambda _: client.post(BASE, json=submitted).status_code, range(2))
            )
        assert sorted(results) == [201, 401]
    finally:
        client.__exit__(None, None, None)
        if user_id:
            await cleanup(migration_engine, user_id)


async def test_provider_outage_is_safe_and_browser_origin_is_checked_before_proof(
    integration_database,
    settings,
    monkeypatch,
):
    app, client, key = app_client(integration_database, settings, monkeypatch)
    try:
        submitted = attempt(client, key, f"{uuid4()}@gmail.com", str(uuid4()))
        assert (
            client.post(BASE, json={**submitted, "refresh_token_delivery": "cookie"}).status_code
            == 403
        )
        assert (
            client.post(
                f"{BASE}/challenges", json={}, headers={"Origin": "https://attacker.example"}
            ).status_code
            == 403
        )

        def unavailable(_):
            raise PyJWKClientConnectionError("sensitive-provider-diagnostic")

        monkeypatch.setattr(
            app.state.google_login_service._verifier._keys, "get_signing_key_from_jwt", unavailable
        )
        response = client.post(BASE, json=submitted)
        assert response.status_code == 503
        assert response.json()["code"] == "federation_unavailable"
        assert "sensitive-provider" not in response.text
        assert "id_token" not in response.text
    finally:
        client.__exit__(None, None, None)


async def test_cookie_google_exchange_uses_existing_origin_and_refresh_policy(
    integration_database,
    settings,
    monkeypatch,
    migration_engine,
):
    from app.core.config import AuthenticationSettings

    auth = AuthenticationSettings(
        private_key_path=settings.auth.private_key_path,
        refresh_cookie_secure=False,
        refresh_cookie_allowed_origins=["https://web.example.org"],
    )
    configured = settings.model_copy(update={"auth": auth})
    _, client, key = app_client(integration_database, configured, monkeypatch)
    user_id = None
    try:
        submitted = attempt(client, key, f"{uuid4()}@gmail.com", str(uuid4()))
        response = client.post(
            BASE,
            json={**submitted, "refresh_token_delivery": "cookie"},
            headers={"Origin": "https://web.example.org"},
        )
        assert response.status_code == 201
        user_id = UUID(response.json()["identity"]["user_id"])
        assert "refresh_token" not in response.json()
        assert "HttpOnly" in response.headers["set-cookie"]
        assert "Path=/api/v1/users/sessions" in response.headers["set-cookie"]
        assert (
            client.post(
                "/api/v1/users/sessions/refresh", headers={"Origin": "https://web.example.org"}
            ).status_code
            == 200
        )
    finally:
        client.__exit__(None, None, None)
        if user_id:
            await cleanup(migration_engine, user_id)


@pytest.mark.parametrize(
    "change",
    [
        {"status": "suspended"},
        {"security_version": 2},
        {"password_hash": "changed-hash"},
    ],
)
async def test_security_change_after_snapshot_cannot_create_session(
    integration_database,
    settings,
    monkeypatch,
    migration_engine,
    change,
):
    app, client, key = app_client(integration_database, settings, monkeypatch)
    email, subject = f"{uuid4()}@gmail.com", str(uuid4())
    user_id = None
    try:
        first = client.post(BASE, json=attempt(client, key, email, subject))
        assert first.status_code == 201
        user_id = UUID(first.json()["identity"]["user_id"])
        repository = app.state.google_login_service._unit_of_work
        original = repository.find_account

        async def changed_after_snapshot(subject, email):
            candidate = await original(subject, email)
            async with repository._session_factory.begin() as db:
                await db.execute(update(User).where(User.id == user_id).values(**change))
            return candidate

        monkeypatch.setattr(repository, "find_account", changed_after_snapshot)
        response = client.post(BASE, json=attempt(client, key, email, subject))
        assert response.status_code == 401
        async with migration_engine.connect() as db:
            sessions = (
                (await db.execute(select(Session.id).where(Session.user_id == user_id)))
                .scalars()
                .all()
            )
        assert len(sessions) == 1
    finally:
        client.__exit__(None, None, None)
        if user_id:
            await cleanup(migration_engine, user_id)


async def test_new_third_party_google_email_requires_the_existing_registration_path(
    integration_database,
    settings,
    monkeypatch,
    runtime_engine,
):
    _, client, key = app_client(integration_database, settings, monkeypatch)
    email = f"{uuid4()}@example.org"
    try:
        response = client.post(BASE, json=attempt(client, key, email, str(uuid4())))
        assert response.status_code == 409
        assert response.json()["code"] == "federated_registration_required"
        async with runtime_engine.connect() as db:
            assert await db.scalar(select(User.id).where(User.email == email)) is None
    finally:
        client.__exit__(None, None, None)


async def test_two_first_logins_cannot_create_duplicate_accounts(
    integration_database,
    settings,
    monkeypatch,
    runtime_engine,
    migration_engine,
):
    app, client, key = app_client(integration_database, settings, monkeypatch)
    email, subject = f"{uuid4()}@gmail.com", str(uuid4())
    user_id = None
    repository = app.state.google_login_service._unit_of_work
    original = repository.find_account
    both_read = asyncio.Event()
    arrived = 0

    async def simultaneous_snapshot(subject, email):
        nonlocal arrived
        result = await original(subject, email)
        assert result is None
        arrived += 1
        if arrived == 2:
            both_read.set()
        await both_read.wait()
        return result

    try:
        submitted = [attempt(client, key, email, subject) for _ in range(2)]
        monkeypatch.setattr(repository, "find_account", simultaneous_snapshot)
        with ThreadPoolExecutor(max_workers=2) as executor:
            responses = list(executor.map(lambda data: client.post(BASE, json=data), submitted))
        assert sorted(response.status_code for response in responses) == [201, 409]
        winner = next(response for response in responses if response.status_code == 201)
        user_id = UUID(winner.json()["identity"]["user_id"])
        async with runtime_engine.connect() as db:
            rows = (await db.execute(select(User.id).where(User.email == email))).scalars().all()
            assert rows == [user_id]
            links = (
                (
                    await db.execute(
                        select(FederatedIdentity.user_id).where(
                            FederatedIdentity.subject == subject
                        )
                    )
                )
                .scalars()
                .all()
            )
            assert links == [user_id]
    finally:
        client.__exit__(None, None, None)
        if user_id:
            await cleanup(migration_engine, user_id)
