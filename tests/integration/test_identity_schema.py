from __future__ import annotations

import asyncio
import base64
import hashlib
import subprocess
import sys
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import TYPE_CHECKING
from uuid import UUID, uuid4

import pytest
from pwdlib import PasswordHash
from sqlalchemy import (
    CheckConstraint,
    ForeignKeyConstraint,
    delete,
    func,
    insert,
    select,
    text,
    update,
)
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine, async_sessionmaker

from app.core import health
from app.core.config import HealthSettings
from app.core.factory import create_app
from app.modules.identity.models import (
    AccountAction,
    DevicePinCredential,
    IdentityOutbox,
    PasswordResetToken,
    Profile,
    Session,
    User,
    UserBlock,
)
from app.modules.identity.security import (
    Argon2PasswordProcessor,
    RandomRefreshCredentialIssuer,
    RsaAccessTokenIssuer,
)
from app.modules.identity.sessions.login import InvalidCredentialsError, LoginCommand, LoginService
from app.modules.identity.sessions.repository import SqlAlchemyLoginUnitOfWork

if TYPE_CHECKING:
    from tests.conftest import IntegrationDatabase


async def _create_user(
    connection: AsyncConnection,
    *,
    user_id: UUID | None = None,
    email: str | None = None,
) -> UUID:
    user_id = user_id or uuid4()
    await connection.execute(
        insert(User).values(
            id=user_id,
            email=email or f"{user_id}@example.test",
            password_hash="encoded-password-hash",
        )
    )
    return user_id


async def _assert_integrity_error(
    connection: AsyncConnection,
    statement,
    expected_sqlstate: str,
) -> None:
    with pytest.raises(IntegrityError) as caught:
        async with connection.begin_nested():
            await connection.execute(statement)
    assert caught.value.orig.sqlstate == expected_sqlstate


@pytest.mark.integration
async def test_constraints_reject_invalid_identity_rows(
    database_connection: AsyncConnection,
) -> None:
    now = datetime.now(UTC)
    duplicate_email = f"{uuid4()}@example.test"
    await _create_user(database_connection, email=duplicate_email)
    await _assert_integrity_error(
        database_connection,
        insert(User).values(
            id=uuid4(),
            email=" Not-Normalized@example.test ",
            password_hash="encoded-password-hash",
        ),
        "23514",
    )
    await _assert_integrity_error(
        database_connection,
        insert(User).values(
            id=uuid4(),
            email=duplicate_email,
            password_hash="encoded-password-hash",
        ),
        "23505",
    )
    await _assert_integrity_error(
        database_connection,
        insert(Profile).values(user_id=uuid4(), display_name="Missing User"),
        "23503",
    )

    user_id = await _create_user(database_connection)
    invalid_rows = [
        insert(Profile).values(user_id=user_id, display_name="Invalid Version", version=0),
        insert(Session).values(
            id=uuid4(),
            user_id=user_id,
            refresh_token_hash=b"too-short",
            created_at=now,
            expires_at=now + timedelta(days=1),
        ),
        insert(Session).values(
            id=uuid4(),
            user_id=user_id,
            refresh_token_hash=b"s" * 32,
            created_at=now,
            expires_at=now + timedelta(days=8),
        ),
        insert(Session).values(
            id=uuid4(),
            user_id=user_id,
            refresh_token_hash=b"r" * 32,
            created_at=now,
            expires_at=now + timedelta(days=1),
            revoked_at=now,
        ),
        insert(PasswordResetToken).values(
            id=uuid4(),
            user_id=user_id,
            token_hash=b"e" * 32,
            created_at=now,
            expires_at=now + timedelta(hours=2),
        ),
        insert(PasswordResetToken).values(
            id=uuid4(),
            user_id=user_id,
            token_hash=b"t" * 32,
            created_at=now,
            expires_at=now + timedelta(minutes=30),
            consumed_at=now,
            revoked_at=now,
        ),
        insert(DevicePinCredential).values(
            id=uuid4(),
            user_id=user_id,
            credential_hash=b"too-short",
            pin_hash="argon2-hash",
            enrolled_security_version=1,
        ),
        insert(DevicePinCredential).values(
            id=uuid4(),
            user_id=user_id,
            credential_hash=b"p" * 32,
            pin_hash="argon2-hash",
            enrolled_security_version=1,
            failed_attempts=4,
            locked_until=now + timedelta(minutes=15),
        ),
        insert(AccountAction).values(
            id=uuid4(),
            user_id=user_id,
            origin="staff",
            action="suspended",
            security_version=2,
        ),
        insert(IdentityOutbox).values(
            id=uuid4(),
            user_id=user_id,
            event_type="users.session_revoked.v1",
            payload=[],
        ),
        insert(IdentityOutbox).values(
            id=uuid4(),
            user_id=user_id,
            event_type="users.session_revoked.v1",
            payload={},
            encrypted_payload=b"encrypted",
        ),
        insert(IdentityOutbox).values(
            id=uuid4(),
            user_id=user_id,
            event_type="users.session_revoked.v1",
            payload={},
            published_at=now,
            failed_at=now,
        ),
        insert(UserBlock).values(
            blocker_user_id=user_id,
            blocked_user_id=user_id,
        ),
        update(User).where(User.id == user_id).values(password_failed_attempts=6),
        update(User).where(User.id == user_id).values(password_locked_until=now),
    ]
    for invalid_row in invalid_rows:
        await _assert_integrity_error(database_connection, invalid_row, "23514")


@pytest.mark.integration
async def test_database_constraint_names_match_mapped_names(
    database_connection: AsyncConnection,
) -> None:
    expected = {
        constraint.name
        for table in User.metadata.tables.values()
        for constraint in table.constraints
        if isinstance(constraint, (CheckConstraint, ForeignKeyConstraint))
    }
    actual = set(
        (
            await database_connection.execute(
                text(
                    """
                    SELECT constraint_record.conname
                    FROM pg_catalog.pg_constraint AS constraint_record
                    JOIN pg_catalog.pg_class AS table_record
                      ON table_record.oid = constraint_record.conrelid
                    JOIN pg_catalog.pg_namespace AS schema_record
                      ON schema_record.oid = table_record.relnamespace
                    WHERE schema_record.nspname = 'public'
                      AND table_record.relname IN (
                          'users', 'profiles', 'sessions', 'password_reset_tokens',
                          'device_pin_credentials', 'account_actions', 'identity_outbox',
                          'user_blocks',
                          'federated_identities', 'federated_login_attempts',
                          'two_factor_configurations', 'two_factor_recovery_codes',
                          'two_factor_challenges', 'user_activity_days', 'user_activity_coverage',
                              'platform_incidents'
                      )
                      AND constraint_record.contype IN ('c', 'f')
                    """
                )
            )
        ).scalars()
    )

    assert actual == expected


@pytest.mark.integration
async def test_registration_transaction_rolls_back_account_and_profile(
    runtime_engine: AsyncEngine,
) -> None:
    user_id = uuid4()
    async with runtime_engine.connect() as connection:
        transaction = await connection.begin()
        await connection.execute(
            insert(User).values(
                id=user_id,
                email=f"{user_id}@example.test",
                password_hash="encoded-password-hash",
            )
        )
        await connection.execute(
            insert(Profile).values(user_id=user_id, display_name="Rollback Test")
        )
        await transaction.rollback()

    async with runtime_engine.connect() as connection:
        assert await connection.scalar(select(User.id).where(User.id == user_id)) is None
        assert (
            await connection.scalar(select(Profile.user_id).where(Profile.user_id == user_id))
            is None
        )


@pytest.mark.integration
async def test_only_one_concurrent_profile_version_update_wins(
    runtime_engine: AsyncEngine,
) -> None:
    user_id = uuid4()
    async with runtime_engine.begin() as connection:
        await _create_user(connection, user_id=user_id, email=f"{user_id}@example.test")
        await connection.execute(
            insert(Profile).values(user_id=user_id, display_name="Original Name")
        )

    async def rename(display_name: str) -> UUID | None:
        async with runtime_engine.begin() as connection:
            return await connection.scalar(
                update(Profile)
                .where(Profile.user_id == user_id, Profile.version == 1)
                .values(display_name=display_name, version=Profile.version + 1)
                .returning(Profile.user_id)
            )

    try:
        results = await asyncio.gather(rename("First Name"), rename("Second Name"))
        assert sum(result == user_id for result in results) == 1
    finally:
        async with runtime_engine.begin() as connection:
            await connection.execute(delete(Profile).where(Profile.user_id == user_id))
            await connection.execute(delete(User).where(User.id == user_id))


@pytest.mark.integration
async def test_only_one_concurrent_session_rotation_wins(runtime_engine: AsyncEngine) -> None:
    user_id = uuid4()
    session_id = uuid4()
    original_hash = b"o" * 32

    async with runtime_engine.begin() as connection:
        await _create_user(connection, user_id=user_id, email=f"{user_id}@example.test")
        await connection.execute(
            insert(Session).values(
                id=session_id,
                user_id=user_id,
                refresh_token_hash=original_hash,
                expires_at=datetime.now(UTC) + timedelta(days=1),
            )
        )

    async def rotate(new_hash: bytes) -> UUID | None:
        async with runtime_engine.begin() as connection:
            return await connection.scalar(
                update(Session)
                .where(
                    Session.id == session_id,
                    Session.refresh_token_hash == original_hash,
                    Session.revoked_at.is_(None),
                )
                .values(refresh_token_hash=new_hash, refreshed_at=datetime.now(UTC))
                .returning(Session.id)
            )

    try:
        results = await asyncio.gather(rotate(b"a" * 32), rotate(b"b" * 32))
        assert sum(result == session_id for result in results) == 1
    finally:
        async with runtime_engine.begin() as connection:
            await connection.execute(delete(Session).where(Session.id == session_id))
            await connection.execute(delete(User).where(User.id == user_id))


def _login_service(
    private_key_path: Path,
    session_factory,
    unit_of_work=None,
    password_verifier=None,
) -> LoginService:
    access_tokens = RsaAccessTokenIssuer.from_private_key_path(
        private_key_path,
        key_id="integration-key-1",
        issuer="discordia-users",
        audience="discordia-api",
        ttl_seconds=900,
    )
    return LoginService(
        unit_of_work=unit_of_work or SqlAlchemyLoginUnitOfWork(session_factory),
        password_verifier=password_verifier or Argon2PasswordProcessor(max_concurrency=2),
        refresh_credential_issuer=RandomRefreshCredentialIssuer(),
        access_token_issuer=access_tokens,
        session_ttl_seconds=604800,
    )


@pytest.mark.integration
async def test_login_persists_only_the_refresh_token_hash(
    runtime_engine: AsyncEngine,
    rsa_private_key_path: Path,
) -> None:
    user_id = uuid4()
    password = "CorrectPassword1"
    password_hash = PasswordHash.recommended().hash(password)
    async with runtime_engine.begin() as connection:
        await connection.execute(
            insert(User).values(
                id=user_id,
                email=f"{user_id}@example.test",
                password_hash=password_hash,
            )
        )

    session_factory = async_sessionmaker(runtime_engine, expire_on_commit=False)
    try:
        established = await _login_service(rsa_private_key_path, session_factory).establish(
            LoginCommand(email=f"{user_id}@example.test", password=password),
        )

        token_bytes = base64.urlsafe_b64decode(established.refresh_token + "=")
        async with runtime_engine.connect() as connection:
            stored_hash = await connection.scalar(
                select(Session.refresh_token_hash).where(Session.id == established.session_id)
            )
        assert stored_hash == hashlib.sha256(token_bytes).digest()
        assert established.session_expires_at <= datetime.now(UTC) + timedelta(days=7)
    finally:
        async with runtime_engine.begin() as connection:
            await connection.execute(delete(Session).where(Session.user_id == user_id))
            await connection.execute(delete(User).where(User.id == user_id))


@pytest.mark.integration
async def test_login_releases_snapshot_connection_before_password_verification(
    runtime_engine: AsyncEngine,
    rsa_private_key_path: Path,
) -> None:
    user_id = uuid4()
    async with runtime_engine.begin() as connection:
        await _create_user(connection, user_id=user_id, email=f"{user_id}@example.test")

    class PoolObservingVerifier:
        async def verify(self, _password, _encoded_hash):
            assert runtime_engine.pool.checkedout() == 0
            return True

    session_factory = async_sessionmaker(runtime_engine, expire_on_commit=False)
    try:
        await _login_service(
            rsa_private_key_path,
            session_factory,
            password_verifier=PoolObservingVerifier(),
        ).establish(LoginCommand(email=f"{user_id}@example.test", password="password"))
    finally:
        async with runtime_engine.begin() as connection:
            await connection.execute(delete(Session).where(Session.user_id == user_id))
            await connection.execute(delete(User).where(User.id == user_id))


@pytest.mark.integration
async def test_real_http_login_creates_a_session(
    integration_database: IntegrationDatabase,
    runtime_engine: AsyncEngine,
) -> None:
    from fastapi.testclient import TestClient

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
        application = create_app(integration_database.runtime)
        with TestClient(application) as client:
            response = client.post(
                "/api/v1/users/sessions",
                json={
                    "email": f"{user_id}@example.test",
                    "password": password,
                    "refresh_token_delivery": "body",
                },
            )

        assert response.status_code == 201
        assert response.headers["cache-control"] == "no-store"
        assert response.json()["identity"]["user_id"] == str(user_id)
        assert "refresh_token" in response.json()
    finally:
        async with runtime_engine.begin() as connection:
            await connection.execute(delete(Session).where(Session.user_id == user_id))
            await connection.execute(delete(User).where(User.id == user_id))


@pytest.mark.integration
async def test_five_concurrent_wrong_passwords_lock_login_until_the_lock_expires(
    runtime_engine: AsyncEngine,
    rsa_private_key_path: Path,
) -> None:
    user_id = uuid4()
    email = f"{user_id}@example.test"
    password = "CorrectPassword1"
    async with runtime_engine.begin() as connection:
        await connection.execute(
            insert(User).values(
                id=user_id,
                email=email,
                password_hash=PasswordHash.recommended().hash(password),
            )
        )

    session_factory = async_sessionmaker(runtime_engine, expire_on_commit=False)
    service = _login_service(rsa_private_key_path, session_factory)

    async def lockout_state():
        async with runtime_engine.connect() as connection:
            return (
                await connection.execute(
                    select(User.password_failed_attempts, User.password_locked_until).where(
                        User.id == user_id
                    )
                )
            ).one()

    try:
        # Each attempt must count: an unserialized read-then-write would lose updates.
        results = await asyncio.gather(
            *(
                service.establish(LoginCommand(email=email, password="WrongPassword1"))
                for _ in range(5)
            ),
            return_exceptions=True,
        )
        assert all(isinstance(result, InvalidCredentialsError) for result in results)
        failed_attempts, locked_until = await lockout_state()
        assert failed_attempts == 5
        assert locked_until > datetime.now(UTC) + timedelta(minutes=14)

        with pytest.raises(InvalidCredentialsError):
            await service.establish(LoginCommand(email=email, password=password))
        async with runtime_engine.connect() as connection:
            session_count = await connection.scalar(
                select(func.count()).select_from(Session).where(Session.user_id == user_id)
            )
        assert session_count == 0
        assert await lockout_state() == (5, locked_until)

        async with runtime_engine.begin() as connection:
            await connection.execute(
                update(User)
                .where(User.id == user_id)
                .values(password_locked_until=datetime.now(UTC) - timedelta(seconds=1))
            )
        established = await service.establish(LoginCommand(email=email, password=password))

        assert established.user_id == user_id
        assert await lockout_state() == (0, None)
    finally:
        async with runtime_engine.begin() as connection:
            await connection.execute(delete(Session).where(Session.user_id == user_id))
            await connection.execute(delete(User).where(User.id == user_id))


@pytest.mark.integration
async def test_security_transition_between_verification_and_lock_rejects_login(
    runtime_engine: AsyncEngine,
    rsa_private_key_path: Path,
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

    class SuspendingUnitOfWork(SqlAlchemyLoginUnitOfWork):
        async def find_authentication_candidate(self, email):
            found = await super().find_authentication_candidate(email)
            async with runtime_engine.begin() as connection:
                await connection.execute(
                    update(User)
                    .where(User.id == user_id)
                    .values(status="suspended", security_version=User.security_version + 1)
                )
            return found

    session_factory = async_sessionmaker(runtime_engine, expire_on_commit=False)
    try:
        with pytest.raises(InvalidCredentialsError):
            await _login_service(
                rsa_private_key_path,
                session_factory,
                unit_of_work=SuspendingUnitOfWork(session_factory),
            ).establish(LoginCommand(email=f"{user_id}@example.test", password=password))

        async with runtime_engine.connect() as connection:
            session_count = await connection.scalar(
                select(func.count()).select_from(Session).where(Session.user_id == user_id)
            )
        assert session_count == 0
    finally:
        async with runtime_engine.begin() as connection:
            await connection.execute(delete(Session).where(Session.user_id == user_id))
            await connection.execute(delete(User).where(User.id == user_id))


@pytest.mark.integration
async def test_only_one_concurrent_outstanding_reset_token_wins(
    runtime_engine: AsyncEngine,
) -> None:
    user_id = uuid4()
    async with runtime_engine.begin() as connection:
        await _create_user(connection, user_id=user_id, email=f"{user_id}@example.test")

    async def issue(token_hash: bytes) -> bool:
        try:
            async with runtime_engine.begin() as connection:
                await connection.execute(
                    insert(PasswordResetToken).values(
                        id=uuid4(),
                        user_id=user_id,
                        token_hash=token_hash,
                    )
                )
        except IntegrityError:
            return False
        return True

    try:
        results = await asyncio.gather(issue(b"a" * 32), issue(b"b" * 32))
        assert sum(results) == 1
    finally:
        async with runtime_engine.begin() as connection:
            await connection.execute(
                delete(PasswordResetToken).where(PasswordResetToken.user_id == user_id)
            )
            await connection.execute(delete(User).where(User.id == user_id))


@pytest.mark.integration
async def test_runtime_role_has_only_approved_table_privileges(
    runtime_engine: AsyncEngine,
) -> None:
    expected = {
        "SELECT": True,
        "INSERT": True,
        "UPDATE": False,
        "DELETE": False,
        "TRUNCATE": False,
        "REFERENCES": False,
        "TRIGGER": False,
    }
    async with runtime_engine.connect() as connection:
        privileges = {
            privilege: await connection.scalar(
                text("SELECT has_table_privilege(current_user, 'account_actions', :privilege)"),
                {"privilege": privilege},
            )
            for privilege in expected
        }
        history_privileges = {
            privilege: await connection.scalar(
                text("SELECT has_table_privilege(current_user, 'alembic_version', :privilege)"),
                {"privilege": privilege},
            )
            for privilege in ("SELECT", "INSERT", "UPDATE", "DELETE")
        }
        block_privileges = {
            privilege: await connection.scalar(
                text("SELECT has_table_privilege(current_user, 'user_blocks', :privilege)"),
                {"privilege": privilege},
            )
            for privilege in expected
        }

    assert privileges == expected
    assert history_privileges == {
        "SELECT": True,
        "INSERT": False,
        "UPDATE": False,
        "DELETE": False,
    }
    assert block_privileges == expected | {"UPDATE": False, "DELETE": True}


@pytest.mark.integration
async def test_runtime_can_append_and_read_account_actions(
    database_connection: AsyncConnection,
) -> None:
    user_id = await _create_user(database_connection)
    action_id = uuid4()
    await database_connection.execute(
        insert(AccountAction).values(
            id=action_id,
            user_id=user_id,
            origin="bootstrap",
            action="staff_granted",
            security_version=2,
        )
    )

    assert (
        await database_connection.scalar(
            select(AccountAction.id).where(AccountAction.id == action_id)
        )
        == action_id
    )


@pytest.mark.integration
@pytest.mark.parametrize(
    "statement",
    [
        "CREATE TABLE runtime_must_not_create (id integer)",
        "CREATE TEMPORARY TABLE runtime_must_not_create_temp (id integer)",
        "UPDATE account_actions SET reason = NULL WHERE false",
        "DELETE FROM account_actions WHERE false",
        "UPDATE alembic_version SET version_num = version_num WHERE false",
        "DELETE FROM alembic_version WHERE false",
    ],
)
async def test_runtime_role_cannot_mutate_schema_or_protected_history(
    runtime_engine: AsyncEngine,
    statement: str,
) -> None:
    with pytest.raises(DBAPIError) as caught:
        async with runtime_engine.begin() as connection:
            await connection.execute(text(statement))
    assert caught.value.orig.sqlstate == "42501"


@pytest.mark.integration
def test_alembic_reports_no_model_drift(integration_database: IntegrationDatabase) -> None:
    completed = subprocess.run(
        [sys.executable, "-m", "alembic", "check"],
        cwd=Path(__file__).parents[2],
        env=integration_database.migration_environment(),
        capture_output=True,
        text=True,
        check=False,
        timeout=60,
    )

    assert completed.returncode == 0, "Alembic detected schema drift"


@pytest.mark.integration
def test_real_readiness_accepts_the_migrated_schema(
    integration_database: IntegrationDatabase,
) -> None:
    from fastapi.testclient import TestClient

    application = create_app(integration_database.runtime)
    with TestClient(application) as client:
        response = client.get("/readyz")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


@pytest.mark.integration
def test_real_readiness_deadline_survives_a_stalled_query_and_recovers(
    integration_database: IntegrationDatabase,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from fastapi.testclient import TestClient

    original_query = health.SCHEMA_READINESS_QUERY
    bounded_settings = integration_database.runtime.model_copy(
        update={"health": HealthSettings(readiness_timeout_seconds=2)}
    )
    application = create_app(bounded_settings)

    with TestClient(application) as client:
        live_response = client.get("/livez")
        monkeypatch.setattr(
            health,
            "SCHEMA_READINESS_QUERY",
            "SELECT $1 = $1 AS revision_ready, pg_sleep(30) IS NULL AS schema_ready",
        )
        started_at = time.monotonic()
        unavailable_response = client.get("/readyz")
        elapsed = time.monotonic() - started_at
        monkeypatch.setattr(health, "SCHEMA_READINESS_QUERY", original_query)
        recovered_response = client.get("/readyz")

    assert live_response.status_code == 200
    assert unavailable_response.status_code == 503
    assert elapsed < 4
    assert recovered_response.status_code == 200
