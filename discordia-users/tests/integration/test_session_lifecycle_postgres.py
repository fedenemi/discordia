import asyncio
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import jwt
import pytest
from fastapi.testclient import TestClient
from pwdlib import PasswordHash
from sqlalchemy import delete, func, insert, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker

from app.core.factory import create_app
from app.modules.identity.models import IdentityOutbox, User
from app.modules.identity.models import Session as LoginSession
from app.modules.identity.security import (
    RandomRefreshCredentialIssuer,
    RsaAccessTokenIssuer,
    Sha256RefreshTokenLookupKeyDeriver,
)
from app.modules.identity.sessions import repository as identity_repository
from app.modules.identity.sessions.lifecycle import (
    InvalidSessionError,
    SessionLifecycleService,
    SessionValidationClaims,
)
from app.modules.identity.sessions.repository import SqlAlchemySessionLifecycleRepository
from tests.conftest import IntegrationDatabase


async def _seed_session(
    engine: AsyncEngine,
    token_hash: bytes,
    now: datetime,
) -> tuple[UUID, UUID, datetime]:
    user_id = uuid4()
    session_id = uuid4()
    expires_at = now + timedelta(days=1)
    async with engine.begin() as connection:
        await connection.execute(
            insert(User).values(
                id=user_id,
                email=f"{user_id}@example.test",
                password_hash="encoded-password-hash",
                is_staff=True,
                security_version=3,
            )
        )
        await connection.execute(
            insert(LoginSession).values(
                id=session_id,
                user_id=user_id,
                refresh_token_hash=token_hash,
                created_at=now - timedelta(days=1),
                expires_at=expires_at,
            )
        )
    return user_id, session_id, expires_at


async def _clean_session(engine: AsyncEngine, user_id: UUID) -> None:
    async with engine.begin() as connection:
        await connection.execute(delete(IdentityOutbox).where(IdentityOutbox.user_id == user_id))
        await connection.execute(delete(LoginSession).where(LoginSession.user_id == user_id))
        await connection.execute(delete(User).where(User.id == user_id))


def _build_session_lifecycle(
    engine: AsyncEngine,
    private_key_path: Path,
    now: datetime,
) -> SessionLifecycleService:
    session_factory = async_sessionmaker(engine, expire_on_commit=False)
    return SessionLifecycleService(
        session_repository=SqlAlchemySessionLifecycleRepository(session_factory),
        refresh_token_lookup_key_deriver=Sha256RefreshTokenLookupKeyDeriver(),
        refresh_credential_issuer=RandomRefreshCredentialIssuer(),
        access_token_issuer=RsaAccessTokenIssuer.from_private_key_path(
            private_key_path,
            key_id="integration-key-1",
            issuer="discordia-users",
            audience="discordia-api",
            ttl_seconds=900,
        ),
        clock=lambda: now,
    )


async def _assert_invalid(
    session_lifecycle: SessionLifecycleService,
    claims: SessionValidationClaims,
) -> None:
    with pytest.raises(InvalidSessionError):
        await session_lifecycle.validate(claims)


@pytest.mark.integration
async def test_validation_enforces_every_current_account_and_session_state(
    runtime_engine: AsyncEngine,
    rsa_private_key_path: Path,
) -> None:
    now = datetime.now(UTC)
    refresh_credential = RandomRefreshCredentialIssuer().issue()
    user_id, session_id, _ = await _seed_session(
        runtime_engine,
        refresh_credential.lookup_key,
        now,
    )
    session_lifecycle = _build_session_lifecycle(runtime_engine, rsa_private_key_path, now)
    claims = SessionValidationClaims(user_id, session_id, 3)

    try:
        current_identity = await session_lifecycle.validate(claims)
        assert (
            current_identity.user_id,
            current_identity.session_id,
            current_identity.security_version,
            current_identity.is_staff,
        ) == (
            user_id,
            session_id,
            3,
            True,
        )
        await _assert_invalid(
            session_lifecycle,
            SessionValidationClaims(user_id, session_id, 2),
        )
        await _assert_invalid(
            session_lifecycle,
            SessionValidationClaims(user_id, uuid4(), 3),
        )

        async with runtime_engine.begin() as connection:
            await connection.execute(
                update(User).where(User.id == user_id).values(status="suspended")
            )
        await _assert_invalid(session_lifecycle, claims)

        async with runtime_engine.begin() as connection:
            await connection.execute(update(User).where(User.id == user_id).values(status="active"))
            await connection.execute(
                update(LoginSession)
                .where(LoginSession.id == session_id)
                .values(expires_at=now - timedelta(seconds=1))
            )
        await _assert_invalid(session_lifecycle, claims)

        async with runtime_engine.begin() as connection:
            await connection.execute(
                update(LoginSession)
                .where(LoginSession.id == session_id)
                .values(
                    expires_at=now + timedelta(days=1),
                    revoked_at=now,
                    revocation_reason="logout",
                )
            )
        await _assert_invalid(session_lifecycle, claims)
    finally:
        await _clean_session(runtime_engine, user_id)


@pytest.mark.integration
async def test_only_one_real_lifecycle_refresh_wins_and_replay_fails(
    runtime_engine: AsyncEngine,
    rsa_private_key_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now = datetime.now(UTC)
    original_credential = RandomRefreshCredentialIssuer().issue()
    user_id, _, expires_at = await _seed_session(
        runtime_engine,
        original_credential.lookup_key,
        now,
    )
    session_lifecycle = _build_session_lifecycle(runtime_engine, rsa_private_key_path, now)
    original_owner_lookup = identity_repository._find_session_owner_id
    both_refreshes_reached_owner_lookup = asyncio.Barrier(2)

    async def synchronized_owner_lookup(database_session, presented_lookup_key):
        session_owner_id = await original_owner_lookup(
            database_session,
            presented_lookup_key,
        )
        await asyncio.wait_for(
            both_refreshes_reached_owner_lookup.wait(),
            timeout=2,
        )
        return session_owner_id

    monkeypatch.setattr(
        identity_repository,
        "_find_session_owner_id",
        synchronized_owner_lookup,
    )

    async def attempt_refresh():
        try:
            return await session_lifecycle.refresh(original_credential.client_value)
        except InvalidSessionError:
            return None

    try:
        results = await asyncio.gather(attempt_refresh(), attempt_refresh())
        monkeypatch.setattr(
            identity_repository,
            "_find_session_owner_id",
            original_owner_lookup,
        )
        winners = [refresh_result for refresh_result in results if refresh_result is not None]
        assert len(winners) == 1
        winner = winners[0]
        assert winner.session_expires_at == expires_at
        assert winner.access_token_expires_at <= expires_at

        expected_lookup_key = Sha256RefreshTokenLookupKeyDeriver().derive(winner.refresh_token)
        async with runtime_engine.connect() as connection:
            stored = (
                await connection.execute(
                    select(LoginSession.refresh_token_hash, LoginSession.expires_at).where(
                        LoginSession.user_id == user_id
                    )
                )
            ).one()
        assert stored.refresh_token_hash == expected_lookup_key
        assert stored.expires_at == expires_at
        with pytest.raises(InvalidSessionError):
            await session_lifecycle.refresh(original_credential.client_value)
    finally:
        await _clean_session(runtime_engine, user_id)


@pytest.mark.integration
async def test_logout_revokes_and_enqueues_once_then_validation_fails(
    runtime_engine: AsyncEngine,
    rsa_private_key_path: Path,
) -> None:
    now = datetime.now(UTC)
    refresh_credential = RandomRefreshCredentialIssuer().issue()
    user_id, session_id, _ = await _seed_session(
        runtime_engine,
        refresh_credential.lookup_key,
        now,
    )
    session_lifecycle = _build_session_lifecycle(runtime_engine, rsa_private_key_path, now)

    try:
        await session_lifecycle.logout(refresh_credential.client_value)
        await session_lifecycle.logout(refresh_credential.client_value)

        async with runtime_engine.connect() as connection:
            session_row = (
                await connection.execute(
                    select(LoginSession.revoked_at, LoginSession.revocation_reason).where(
                        LoginSession.id == session_id
                    )
                )
            ).one()
            events = (
                (
                    await connection.execute(
                        select(IdentityOutbox.payload).where(
                            IdentityOutbox.user_id == user_id,
                            IdentityOutbox.event_type == "users.session_revoked.v1",
                        )
                    )
                )
                .scalars()
                .all()
            )

        assert session_row == (now, "logout")
        assert events == [
            {
                "user_id": str(user_id),
                "session_id": str(session_id),
                "revoked_at": now.isoformat(),
            }
        ]
        await _assert_invalid(
            session_lifecycle,
            SessionValidationClaims(user_id, session_id, 3),
        )
    finally:
        await _clean_session(runtime_engine, user_id)


@pytest.mark.integration
async def test_logout_rolls_back_revocation_when_outbox_insert_fails(
    runtime_engine: AsyncEngine,
    rsa_private_key_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now = datetime.now(UTC)
    refresh_credential = RandomRefreshCredentialIssuer().issue()
    user_id, session_id, _ = await _seed_session(
        runtime_engine,
        refresh_credential.lookup_key,
        now,
    )
    duplicate_event_id = uuid4()
    async with runtime_engine.begin() as connection:
        await connection.execute(
            insert(IdentityOutbox).values(
                id=duplicate_event_id,
                user_id=user_id,
                event_type="users.session_revoked.v1",
                payload={},
            )
        )
    monkeypatch.setattr(
        "app.modules.identity.sessions.revocation.uuid4",
        lambda: duplicate_event_id,
    )
    session_lifecycle = _build_session_lifecycle(runtime_engine, rsa_private_key_path, now)

    try:
        with pytest.raises(IntegrityError):
            await session_lifecycle.logout(refresh_credential.client_value)

        async with runtime_engine.connect() as connection:
            revoked_at = await connection.scalar(
                select(LoginSession.revoked_at).where(LoginSession.id == session_id)
            )
            event_count = await connection.scalar(
                select(func.count())
                .select_from(IdentityOutbox)
                .where(IdentityOutbox.user_id == user_id)
            )
        assert revoked_at is None
        assert event_count == 1
    finally:
        await _clean_session(runtime_engine, user_id)


@pytest.mark.integration
@pytest.mark.parametrize("session_state", ["unknown", "expired", "revoked"])
async def test_real_http_refresh_hides_invalid_session_state(
    integration_database: IntegrationDatabase,
    runtime_engine: AsyncEngine,
    session_state: str,
) -> None:
    now = datetime.now(UTC)
    stored_credential = RandomRefreshCredentialIssuer().issue()
    user_id, session_id, _ = await _seed_session(
        runtime_engine,
        stored_credential.lookup_key,
        now,
    )
    presented_refresh_token = stored_credential.client_value

    try:
        if session_state == "unknown":
            presented_refresh_token = RandomRefreshCredentialIssuer().issue().client_value
        else:
            invalid_state = (
                {"expires_at": now - timedelta(seconds=1)}
                if session_state == "expired"
                else {"revoked_at": now, "revocation_reason": "logout"}
            )
            async with runtime_engine.begin() as connection:
                await connection.execute(
                    update(LoginSession)
                    .where(LoginSession.id == session_id)
                    .values(**invalid_state)
                )

        with TestClient(create_app(integration_database.runtime)) as client:
            response = client.post(
                "/api/v1/users/sessions/refresh",
                json={"refresh_token": presented_refresh_token},
            )

        assert response.status_code == 401
        assert response.headers["cache-control"] == "no-store"
        assert response.json() == {
            "code": "invalid_session",
            "message": "Session is invalid or expired.",
        }
    finally:
        await _clean_session(runtime_engine, user_id)


@pytest.mark.integration
async def test_real_http_refresh_validation_and_logout_flow(
    integration_database: IntegrationDatabase,
    runtime_engine: AsyncEngine,
) -> None:
    user_id = uuid4()
    password = "CorrectPassword1"
    async with runtime_engine.begin() as connection:
        await connection.execute(
            insert(User).values(
                id=user_id,
                email=f"{user_id}@example.test",
                password_hash=PasswordHash.recommended().hash(password),
            )
        )

    try:
        with TestClient(create_app(integration_database.runtime)) as client:
            login = client.post(
                "/api/v1/users/sessions",
                json={
                    "email": f"{user_id}@example.test",
                    "password": password,
                    "refresh_token_delivery": "body",
                },
            )
            original_refresh = login.json()["refresh_token"]
            refreshed = client.post(
                "/api/v1/users/sessions/refresh",
                json={"refresh_token": original_refresh},
            )
            replay = client.post(
                "/api/v1/users/sessions/refresh",
                json={"refresh_token": original_refresh},
            )
            claims = jwt.decode(
                refreshed.json()["access_token"],
                options={"verify_signature": False},
            )
            validation_payload = {
                "user_id": claims["sub"],
                "session_id": claims["sid"],
                "security_version": claims["sv"],
            }
            validation_response = client.post(
                "/internal/v1/session-validations",
                json=validation_payload,
            )
            logout = client.request(
                "DELETE",
                "/api/v1/users/sessions/current",
                json={"refresh_token": refreshed.json()["refresh_token"]},
            )
            post_logout_validation = client.post(
                "/internal/v1/session-validations",
                json=validation_payload,
            )

        assert login.status_code == 201
        assert refreshed.status_code == 200
        assert replay.status_code == 401
        assert replay.json() == {
            "code": "invalid_session",
            "message": "Session is invalid or expired.",
        }
        assert validation_response.status_code == 200
        assert logout.status_code == 204
        assert post_logout_validation.status_code == 401
    finally:
        await _clean_session(runtime_engine, user_id)
