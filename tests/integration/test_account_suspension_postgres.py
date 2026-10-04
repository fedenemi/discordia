import asyncio
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import jwt
import pytest
from pwdlib import PasswordHash
from sqlalchemy import delete, func, insert, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db.session import create_session_factory
from app.modules.identity.administration.repository import (
    SqlAlchemyAccountSuspensionRepository,
)
from app.modules.identity.administration.service import (
    AdministrativeActor,
    suspend_account,
)
from app.modules.identity.models import AccountAction, IdentityOutbox, User
from app.modules.identity.models import Session as LoginSession
from app.modules.identity.security import (
    Argon2PasswordProcessor,
    RandomRefreshCredentialIssuer,
    RsaAccessTokenIssuer,
    Sha256RefreshTokenLookupKeyDeriver,
)
from app.modules.identity.sessions.lifecycle import (
    InvalidSessionError,
    SessionLifecycleService,
    SessionValidationClaims,
)
from app.modules.identity.sessions.login import (
    EstablishedSession,
    InvalidCredentialsError,
    LoginCommand,
    LoginService,
)
from app.modules.identity.sessions.repository import (
    SqlAlchemyLoginUnitOfWork,
    SqlAlchemySessionLifecycleRepository,
)

NOW = datetime(2026, 10, 4, 12, 0, tzinfo=UTC)
PASSWORD = "CorrectPassword1"


async def create_administration_state(
    engine: AsyncEngine,
    *,
    target_status: str = "active",
    target_security_version: int = 1,
    target_password_hash: str = "encoded-target-password",
    active_session_count: int = 2,
    revoked_session_count: int = 1,
) -> tuple[UUID, UUID, list[UUID], list[UUID]]:
    staff_id = uuid4()
    target_id = uuid4()
    active_session_ids = [uuid4() for _ in range(active_session_count)]
    revoked_session_ids = [uuid4() for _ in range(revoked_session_count)]
    async with engine.begin() as connection:
        await connection.execute(
            insert(User),
            [
                {
                    "id": staff_id,
                    "email": f"{staff_id}@example.test",
                    "password_hash": "encoded-staff-password",
                    "status": "active",
                    "is_staff": True,
                    "security_version": 1,
                    "updated_at": NOW - timedelta(days=1),
                },
                {
                    "id": target_id,
                    "email": f"{target_id}@example.test",
                    "password_hash": target_password_hash,
                    "status": target_status,
                    "is_staff": False,
                    "security_version": target_security_version,
                    "updated_at": NOW - timedelta(days=1),
                },
            ],
        )
        active_sessions = [
            {
                "id": session_id,
                "user_id": target_id,
                "refresh_token_hash": bytes([index + 1]) * 32,
                "created_at": NOW - timedelta(days=1),
                "expires_at": NOW + timedelta(days=5),
            }
            for index, session_id in enumerate(active_session_ids)
        ]
        revoked_sessions = [
            {
                "id": session_id,
                "user_id": target_id,
                "refresh_token_hash": bytes([100 + index]) * 32,
                "created_at": NOW - timedelta(days=2),
                "expires_at": NOW + timedelta(days=4),
                "revoked_at": NOW - timedelta(hours=2),
                "revocation_reason": "logout",
            }
            for index, session_id in enumerate(revoked_session_ids)
        ]
        if active_sessions:
            await connection.execute(insert(LoginSession), active_sessions)
        if revoked_sessions:
            await connection.execute(insert(LoginSession), revoked_sessions)
    return staff_id, target_id, active_session_ids, revoked_session_ids


async def cleanup_administration_state(
    cleanup_engine: AsyncEngine,
    staff_id: UUID,
    target_id: UUID,
) -> None:
    async with cleanup_engine.begin() as connection:
        await connection.execute(
            delete(IdentityOutbox).where(IdentityOutbox.user_id.in_([staff_id, target_id]))
        )
        await connection.execute(
            delete(AccountAction).where(
                (AccountAction.user_id.in_([staff_id, target_id]))
                | (AccountAction.actor_user_id.in_([staff_id, target_id]))
            )
        )
        await connection.execute(
            delete(LoginSession).where(LoginSession.user_id.in_([staff_id, target_id]))
        )
        await connection.execute(delete(User).where(User.id.in_([staff_id, target_id])))


async def suspend(
    engine: AsyncEngine,
    *,
    staff_id: UUID,
    target_id: UUID,
    suspended_at: datetime = NOW,
) -> None:
    await suspend_account(
        actor=AdministrativeActor(user_id=staff_id, is_staff=True),
        target_user_id=target_id,
        repository=SqlAlchemyAccountSuspensionRepository(create_session_factory(engine)),
        clock=lambda: suspended_at,
    )


def build_login_service(
    engine: AsyncEngine,
    private_key_path: Path,
    *,
    now: datetime = NOW,
) -> LoginService:
    return LoginService(
        unit_of_work=SqlAlchemyLoginUnitOfWork(create_session_factory(engine)),
        password_verifier=Argon2PasswordProcessor(max_concurrency=1),
        refresh_credential_issuer=RandomRefreshCredentialIssuer(),
        access_token_issuer=RsaAccessTokenIssuer.from_private_key_path(
            private_key_path,
            key_id="administration-integration-key",
            issuer="discordia-users",
            audience="discordia-api",
            ttl_seconds=900,
        ),
        session_ttl_seconds=7 * 24 * 60 * 60,
        clock=lambda: now,
    )


def build_lifecycle_service(
    engine: AsyncEngine,
    private_key_path: Path,
    *,
    now: datetime,
) -> SessionLifecycleService:
    return SessionLifecycleService(
        session_repository=SqlAlchemySessionLifecycleRepository(create_session_factory(engine)),
        refresh_token_lookup_key_deriver=Sha256RefreshTokenLookupKeyDeriver(),
        refresh_credential_issuer=RandomRefreshCredentialIssuer(),
        access_token_issuer=RsaAccessTokenIssuer.from_private_key_path(
            private_key_path,
            key_id="administration-integration-key",
            issuer="discordia-users",
            audience="discordia-api",
            ttl_seconds=900,
        ),
        clock=lambda: now,
    )


@pytest.mark.integration
async def test_suspension_commits_state_audit_revocations_and_one_event_each(
    runtime_engine: AsyncEngine,
    migration_engine: AsyncEngine,
) -> None:
    (
        staff_id,
        target_id,
        active_session_ids,
        revoked_session_ids,
    ) = await create_administration_state(runtime_engine)
    try:
        await suspend(
            runtime_engine,
            staff_id=staff_id,
            target_id=target_id,
        )

        async with create_session_factory(runtime_engine)() as session:
            target = await session.get(User, target_id)
            actions = (
                (
                    await session.execute(
                        select(AccountAction).where(AccountAction.user_id == target_id)
                    )
                )
                .scalars()
                .all()
            )
            stored_sessions = {
                stored.id: stored
                for stored in (
                    (
                        await session.execute(
                            select(LoginSession).where(LoginSession.user_id == target_id)
                        )
                    )
                    .scalars()
                    .all()
                )
            }
            events = (
                (
                    await session.execute(
                        select(IdentityOutbox).where(
                            IdentityOutbox.user_id == target_id,
                            IdentityOutbox.event_type == "users.session_revoked.v1",
                        )
                    )
                )
                .scalars()
                .all()
            )

        assert target.status == "suspended"
        assert target.security_version == 2
        assert target.updated_at == NOW
        assert len(actions) == 1
        assert (
            actions[0].actor_user_id,
            actions[0].origin,
            actions[0].action,
            actions[0].security_version,
            actions[0].reason,
            actions[0].created_at,
        ) == (staff_id, "staff", "suspended", 2, None, NOW)
        assert all(
            stored_sessions[session_id].revoked_at == NOW
            and stored_sessions[session_id].revocation_reason == "suspension"
            for session_id in active_session_ids
        )
        assert all(
            stored_sessions[session_id].revoked_at == NOW - timedelta(hours=2)
            and stored_sessions[session_id].revocation_reason == "logout"
            for session_id in revoked_session_ids
        )
        assert {UUID(event.payload["session_id"]) for event in events} == set(active_session_ids)
        assert all(event.payload["revoked_at"] == NOW.isoformat() for event in events)
    finally:
        await cleanup_administration_state(migration_engine, staff_id, target_id)


@pytest.mark.integration
async def test_repeated_suspension_does_not_advance_or_duplicate_anything(
    runtime_engine: AsyncEngine,
    migration_engine: AsyncEngine,
) -> None:
    staff_id, target_id, active_session_ids, _ = await create_administration_state(runtime_engine)
    try:
        await suspend(runtime_engine, staff_id=staff_id, target_id=target_id)
        await suspend(
            runtime_engine,
            staff_id=staff_id,
            target_id=target_id,
            suspended_at=NOW + timedelta(minutes=1),
        )

        async with runtime_engine.connect() as connection:
            stored = (
                await connection.execute(
                    select(User.status, User.security_version).where(User.id == target_id)
                )
            ).one()
            action_count = await connection.scalar(
                select(func.count())
                .select_from(AccountAction)
                .where(AccountAction.user_id == target_id)
            )
            event_count = await connection.scalar(
                select(func.count())
                .select_from(IdentityOutbox)
                .where(IdentityOutbox.user_id == target_id)
            )

        assert stored == ("suspended", 2)
        assert action_count == 1
        assert event_count == len(active_session_ids)
    finally:
        await cleanup_administration_state(migration_engine, staff_id, target_id)


@pytest.mark.integration
async def test_concurrent_suspensions_have_one_transition_and_both_succeed(
    runtime_engine: AsyncEngine,
    migration_engine: AsyncEngine,
) -> None:
    staff_id, target_id, active_session_ids, _ = await create_administration_state(runtime_engine)
    try:
        results = await asyncio.gather(
            suspend(runtime_engine, staff_id=staff_id, target_id=target_id),
            suspend(runtime_engine, staff_id=staff_id, target_id=target_id),
        )

        async with runtime_engine.connect() as connection:
            security_version = await connection.scalar(
                select(User.security_version).where(User.id == target_id)
            )
            action_count = await connection.scalar(
                select(func.count())
                .select_from(AccountAction)
                .where(AccountAction.user_id == target_id)
            )
            event_count = await connection.scalar(
                select(func.count())
                .select_from(IdentityOutbox)
                .where(IdentityOutbox.user_id == target_id)
            )

        assert results == [None, None]
        assert security_version == 2
        assert action_count == 1
        assert event_count == len(active_session_ids)
    finally:
        await cleanup_administration_state(migration_engine, staff_id, target_id)


@pytest.mark.integration
@pytest.mark.parametrize("failure_point", ["audit", "outbox"])
async def test_persistence_failure_rolls_back_the_complete_suspension(
    runtime_engine: AsyncEngine,
    migration_engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
    failure_point: str,
) -> None:
    staff_id, target_id, active_session_ids, _ = await create_administration_state(
        runtime_engine,
        active_session_count=1,
        revoked_session_count=0,
    )
    existing_id = uuid4()
    async with runtime_engine.begin() as connection:
        if failure_point == "audit":
            await connection.execute(
                insert(AccountAction).values(
                    id=existing_id,
                    user_id=target_id,
                    actor_user_id=staff_id,
                    origin="staff",
                    action="suspended",
                    security_version=2,
                    reason="preexisting collision",
                    created_at=NOW - timedelta(days=1),
                )
            )
        else:
            await connection.execute(
                insert(IdentityOutbox).values(
                    id=existing_id,
                    user_id=target_id,
                    event_type="users.session_revoked.v1",
                    payload={},
                )
            )
            monkeypatch.setattr(
                "app.modules.identity.sessions.revocation.uuid4",
                lambda: existing_id,
            )

    try:
        with pytest.raises(IntegrityError):
            await suspend(
                runtime_engine,
                staff_id=staff_id,
                target_id=target_id,
            )

        async with runtime_engine.connect() as connection:
            target = (
                await connection.execute(
                    select(User.status, User.security_version, User.updated_at).where(
                        User.id == target_id
                    )
                )
            ).one()
            stored_session = (
                await connection.execute(
                    select(
                        LoginSession.revoked_at,
                        LoginSession.revocation_reason,
                    ).where(LoginSession.id == active_session_ids[0])
                )
            ).one()
            action_count = await connection.scalar(
                select(func.count())
                .select_from(AccountAction)
                .where(AccountAction.user_id == target_id)
            )
            event_count = await connection.scalar(
                select(func.count())
                .select_from(IdentityOutbox)
                .where(IdentityOutbox.user_id == target_id)
            )

        assert target == ("active", 1, NOW - timedelta(days=1))
        assert stored_session == (None, None)
        assert action_count == (1 if failure_point == "audit" else 0)
        assert event_count == (1 if failure_point == "outbox" else 0)
    finally:
        await cleanup_administration_state(migration_engine, staff_id, target_id)


@pytest.mark.integration
async def test_target_without_sessions_still_transitions_and_is_audited(
    runtime_engine: AsyncEngine,
    migration_engine: AsyncEngine,
) -> None:
    staff_id, target_id, _, _ = await create_administration_state(
        runtime_engine,
        active_session_count=0,
        revoked_session_count=0,
    )
    try:
        await suspend(runtime_engine, staff_id=staff_id, target_id=target_id)

        async with runtime_engine.connect() as connection:
            target = (
                await connection.execute(
                    select(User.status, User.security_version).where(User.id == target_id)
                )
            ).one()
            action_count = await connection.scalar(
                select(func.count())
                .select_from(AccountAction)
                .where(AccountAction.user_id == target_id)
            )
            event_count = await connection.scalar(
                select(func.count())
                .select_from(IdentityOutbox)
                .where(IdentityOutbox.user_id == target_id)
            )

        assert target == ("suspended", 2)
        assert action_count == 1
        assert event_count == 0
    finally:
        await cleanup_administration_state(migration_engine, staff_id, target_id)


@pytest.mark.integration
async def test_issued_access_refresh_and_future_login_are_invalid_after_suspension(
    runtime_engine: AsyncEngine,
    migration_engine: AsyncEngine,
    rsa_private_key_path: Path,
) -> None:
    password_hash = PasswordHash.recommended().hash(PASSWORD)
    staff_id, target_id, _, _ = await create_administration_state(
        runtime_engine,
        target_password_hash=password_hash,
        active_session_count=0,
        revoked_session_count=0,
    )
    login_service = build_login_service(runtime_engine, rsa_private_key_path)
    login_command = LoginCommand(
        email=f"{target_id}@example.test",
        password=PASSWORD,
    )
    try:
        established = await login_service.establish(login_command)
        claims = jwt.decode(
            established.access_token,
            options={"verify_signature": False},
        )
        validation_claims = SessionValidationClaims(
            user_id=UUID(claims["sub"]),
            session_id=UUID(claims["sid"]),
            security_version=claims["sv"],
        )
        await suspend(
            runtime_engine,
            staff_id=staff_id,
            target_id=target_id,
            suspended_at=NOW + timedelta(seconds=1),
        )
        lifecycle = build_lifecycle_service(
            runtime_engine,
            rsa_private_key_path,
            now=NOW + timedelta(seconds=2),
        )

        with pytest.raises(InvalidSessionError):
            await lifecycle.validate(validation_claims)
        with pytest.raises(InvalidSessionError):
            await lifecycle.refresh(established.refresh_token)
        with pytest.raises(InvalidCredentialsError):
            await login_service.establish(login_command)

        async with runtime_engine.begin() as connection:
            await connection.execute(
                update(User).where(User.id == target_id).values(status="active")
            )
        with pytest.raises(InvalidSessionError):
            await lifecycle.validate(validation_claims)

        async with runtime_engine.connect() as connection:
            stored = (
                await connection.execute(
                    select(User.security_version, LoginSession.revocation_reason)
                    .join(LoginSession, LoginSession.user_id == User.id)
                    .where(LoginSession.id == established.session_id)
                )
            ).one()
        assert stored == (2, "suspension")
    finally:
        await cleanup_administration_state(migration_engine, staff_id, target_id)


@pytest.mark.integration
async def test_login_racing_suspension_never_leaves_a_current_session(
    runtime_engine: AsyncEngine,
    migration_engine: AsyncEngine,
    rsa_private_key_path: Path,
) -> None:
    password_hash = PasswordHash.recommended().hash(PASSWORD)
    staff_id, target_id, _, _ = await create_administration_state(
        runtime_engine,
        target_password_hash=password_hash,
        active_session_count=0,
        revoked_session_count=0,
    )
    login_service = build_login_service(runtime_engine, rsa_private_key_path)
    login_command = LoginCommand(
        email=f"{target_id}@example.test",
        password=PASSWORD,
    )
    try:
        login_result, suspension_result = await asyncio.gather(
            login_service.establish(login_command),
            suspend(
                runtime_engine,
                staff_id=staff_id,
                target_id=target_id,
                suspended_at=NOW + timedelta(seconds=1),
            ),
            return_exceptions=True,
        )

        assert suspension_result is None
        assert isinstance(login_result, EstablishedSession | InvalidCredentialsError)
        async with create_session_factory(runtime_engine)() as session:
            target = await session.get(User, target_id)
            sessions = (
                (
                    await session.execute(
                        select(LoginSession).where(LoginSession.user_id == target_id)
                    )
                )
                .scalars()
                .all()
            )

        assert target.status == "suspended"
        assert target.security_version == 2
        assert all(stored.revoked_at is not None for stored in sessions)
        assert all(stored.revocation_reason == "suspension" for stored in sessions)

        if not isinstance(login_result, InvalidCredentialsError):
            lifecycle = build_lifecycle_service(
                runtime_engine,
                rsa_private_key_path,
                now=NOW + timedelta(seconds=2),
            )
            with pytest.raises(InvalidSessionError):
                await lifecycle.validate(
                    SessionValidationClaims(
                        user_id=login_result.user_id,
                        session_id=login_result.session_id,
                        security_version=1,
                    )
                )
    finally:
        await cleanup_administration_state(migration_engine, staff_id, target_id)
