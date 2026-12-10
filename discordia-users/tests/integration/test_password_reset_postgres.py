import asyncio
import base64
import hashlib
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import delete, insert, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db.session import create_session_factory
from app.modules.identity.models import IdentityOutbox, PasswordResetToken, User
from app.modules.identity.models import Session as LoginSession
from app.modules.identity.recovery.repository import SqlAlchemyPasswordResetUnitOfWork
from app.modules.identity.recovery.reset import (
    InvalidRecoveryLinkError,
    PasswordResetCommand,
    PasswordResetService,
)
from app.modules.identity.recovery.security import Sha256RecoveryTokenLookupKeyDeriver
from app.modules.identity.security import Argon2PasswordProcessor
from app.modules.identity.sessions.lifecycle import SessionValidationClaims
from app.modules.identity.sessions.repository import SqlAlchemySessionLifecycleRepository
from app.modules.identity.sessions.revocation import SESSION_REVOKED_EVENT_TYPE

NOW = datetime(2026, 9, 17, 12, 0, tzinfo=UTC)
TOKEN_HASH = hashlib.sha256(bytes([7]) * 32).digest()
TOKEN = base64.urlsafe_b64encode(bytes([7]) * 32).rstrip(b"=").decode()
WRONG_TOKEN = base64.urlsafe_b64encode(bytes([8]) * 32).rstrip(b"=").decode()


class FixedPasswordHasher:
    def __init__(self, password_hash: str) -> None:
        self.password_hash = password_hash

    async def hash(self, _password: str) -> str:
        return self.password_hash


async def create_reset_state(
    engine: AsyncEngine,
    *,
    token_hash: bytes = TOKEN_HASH,
    expires_at: datetime = NOW + timedelta(minutes=50),
    consumed_at: datetime | None = None,
    revoked_at: datetime | None = None,
    active_session_count: int = 2,
) -> tuple[UUID, UUID, list[UUID]]:
    user_id = uuid4()
    reset_id = uuid4()
    session_ids = [uuid4() for _ in range(active_session_count)]
    async with engine.begin() as connection:
        await connection.execute(
            insert(User).values(
                id=user_id,
                email=f"{user_id}@example.com",
                password_hash="encoded-old-password",
                status="active",
                security_version=4,
                updated_at=NOW - timedelta(days=1),
            )
        )
        await connection.execute(
            insert(PasswordResetToken).values(
                id=reset_id,
                user_id=user_id,
                token_hash=token_hash,
                created_at=NOW - timedelta(minutes=10),
                expires_at=expires_at,
                consumed_at=consumed_at,
                revoked_at=revoked_at,
            )
        )
        if session_ids:
            await connection.execute(
                insert(LoginSession),
                [
                    {
                        "id": session_id,
                        "user_id": user_id,
                        "refresh_token_hash": bytes([index + 1]) * 32,
                        "created_at": NOW - timedelta(days=1),
                        "expires_at": NOW + timedelta(days=5),
                    }
                    for index, session_id in enumerate(session_ids)
                ],
            )
    return user_id, reset_id, session_ids


async def cleanup_reset_state(engine: AsyncEngine, user_id: UUID) -> None:
    async with engine.begin() as connection:
        await connection.execute(delete(IdentityOutbox).where(IdentityOutbox.user_id == user_id))
        await connection.execute(
            delete(PasswordResetToken).where(PasswordResetToken.user_id == user_id)
        )
        await connection.execute(delete(LoginSession).where(LoginSession.user_id == user_id))
        await connection.execute(delete(User).where(User.id == user_id))


def reset_service(
    engine: AsyncEngine,
    *,
    password_hash: str = "encoded-new-password",
) -> PasswordResetService:
    return PasswordResetService(
        unit_of_work=SqlAlchemyPasswordResetUnitOfWork(create_session_factory(engine)),
        token_lookup_key_deriver=Sha256RecoveryTokenLookupKeyDeriver(),
        password_hasher=FixedPasswordHasher(password_hash),
        clock=lambda: NOW,
    )


def reset_command(reset_id: UUID, *, token: str = TOKEN) -> PasswordResetCommand:
    return PasswordResetCommand(
        reset_id=str(reset_id),
        token=token,
        new_password="CorrectPassword1",
        new_password_confirmation="CorrectPassword1",
    )


@pytest.mark.integration
async def test_valid_reset_commits_password_token_version_sessions_and_events(
    runtime_engine: AsyncEngine,
) -> None:
    user_id, reset_id, session_ids = await create_reset_state(runtime_engine)
    try:
        # A locked-out owner must be able to get back in by resetting the password.
        async with runtime_engine.begin() as connection:
            await connection.execute(
                update(User)
                .where(User.id == user_id)
                .values(
                    password_failed_attempts=5,
                    password_locked_until=NOW + timedelta(minutes=15),
                )
            )
        password_processor = Argon2PasswordProcessor(max_concurrency=1)
        reset_service = PasswordResetService(
            unit_of_work=SqlAlchemyPasswordResetUnitOfWork(create_session_factory(runtime_engine)),
            token_lookup_key_deriver=Sha256RecoveryTokenLookupKeyDeriver(),
            password_hasher=password_processor,
            clock=lambda: NOW,
        )
        await reset_service.reset(
            PasswordResetCommand(
                reset_id=str(reset_id),
                token=TOKEN,
                new_password="CorrectPassword1",
                new_password_confirmation="CorrectPassword1",
            )
        )

        async with create_session_factory(runtime_engine)() as session:
            user = await session.get(User, user_id)
            token = await session.get(PasswordResetToken, reset_id)
            stored_sessions = (
                (
                    await session.execute(
                        select(LoginSession)
                        .where(LoginSession.user_id == user_id)
                        .order_by(LoginSession.id)
                    )
                )
                .scalars()
                .all()
            )
            events = (
                (
                    await session.execute(
                        select(IdentityOutbox).where(IdentityOutbox.user_id == user_id)
                    )
                )
                .scalars()
                .all()
            )

        assert await password_processor.verify("CorrectPassword1", user.password_hash) is True
        assert user.security_version == 5
        assert user.updated_at == NOW
        assert (user.password_failed_attempts, user.password_locked_until) == (0, None)
        assert token.consumed_at == NOW
        assert token.revoked_at is None
        assert {stored.id for stored in stored_sessions} == set(session_ids)
        assert all(stored.revoked_at == NOW for stored in stored_sessions)
        assert all(stored.revocation_reason == "password_reset" for stored in stored_sessions)
        assert len(events) == len(session_ids)
        assert {event.event_type for event in events} == {SESSION_REVOKED_EVENT_TYPE}
        assert {UUID(event.payload["session_id"]) for event in events} == set(session_ids)
    finally:
        await cleanup_reset_state(runtime_engine, user_id)


@pytest.mark.integration
@pytest.mark.parametrize("terminal_state", ["expired", "consumed", "revoked", "wrong_bearer"])
async def test_unusable_reset_leaves_all_account_state_unchanged(
    runtime_engine: AsyncEngine,
    terminal_state: str,
) -> None:
    user_id, reset_id, session_ids = await create_reset_state(
        runtime_engine,
        expires_at=NOW if terminal_state == "expired" else NOW + timedelta(minutes=50),
        consumed_at=NOW - timedelta(minutes=1) if terminal_state == "consumed" else None,
        revoked_at=NOW - timedelta(minutes=1) if terminal_state == "revoked" else None,
    )
    try:
        with pytest.raises(InvalidRecoveryLinkError):
            await reset_service(runtime_engine).reset(
                reset_command(
                    reset_id,
                    token=WRONG_TOKEN if terminal_state == "wrong_bearer" else TOKEN,
                )
            )

        async with create_session_factory(runtime_engine)() as session:
            user = await session.get(User, user_id)
            token = await session.get(PasswordResetToken, reset_id)
            stored_sessions = (
                (await session.execute(select(LoginSession).where(LoginSession.user_id == user_id)))
                .scalars()
                .all()
            )
            events = (
                (
                    await session.execute(
                        select(IdentityOutbox).where(IdentityOutbox.user_id == user_id)
                    )
                )
                .scalars()
                .all()
            )

        assert user.password_hash == "encoded-old-password"
        assert user.security_version == 4
        assert token.consumed_at == (
            NOW - timedelta(minutes=1) if terminal_state == "consumed" else None
        )
        assert {stored.id for stored in stored_sessions} == set(session_ids)
        assert all(stored.revoked_at is None for stored in stored_sessions)
        assert events == []
    finally:
        await cleanup_reset_state(runtime_engine, user_id)


@pytest.mark.integration
async def test_concurrent_reuse_has_one_winner_and_one_security_transition(
    runtime_engine: AsyncEngine,
) -> None:
    user_id, reset_id, session_ids = await create_reset_state(
        runtime_engine,
        active_session_count=1,
    )
    try:
        results = await asyncio.gather(
            reset_service(runtime_engine, password_hash="encoded-winner-a").reset(
                reset_command(reset_id)
            ),
            reset_service(runtime_engine, password_hash="encoded-winner-b").reset(
                reset_command(reset_id)
            ),
            return_exceptions=True,
        )

        async with create_session_factory(runtime_engine)() as session:
            user = await session.get(User, user_id)
            token = await session.get(PasswordResetToken, reset_id)
            stored_session = await session.get(LoginSession, session_ids[0])
            events = (
                (
                    await session.execute(
                        select(IdentityOutbox).where(IdentityOutbox.user_id == user_id)
                    )
                )
                .scalars()
                .all()
            )

        assert sum(result is None for result in results) == 1
        assert sum(isinstance(result, InvalidRecoveryLinkError) for result in results) == 1
        assert user.password_hash in {"encoded-winner-a", "encoded-winner-b"}
        assert user.security_version == 5
        assert token.consumed_at == NOW
        assert stored_session.revocation_reason == "password_reset"
        assert len(events) == 1
    finally:
        await cleanup_reset_state(runtime_engine, user_id)


@pytest.mark.integration
async def test_reset_failure_rolls_back_every_security_change(runtime_engine: AsyncEngine) -> None:
    user_id, reset_id, session_ids = await create_reset_state(
        runtime_engine,
        active_session_count=1,
    )
    try:
        with pytest.raises(IntegrityError):
            await reset_service(runtime_engine, password_hash="").reset(reset_command(reset_id))

        async with create_session_factory(runtime_engine)() as session:
            user = await session.get(User, user_id)
            token = await session.get(PasswordResetToken, reset_id)
            stored_session = await session.get(LoginSession, session_ids[0])
            events = (
                (
                    await session.execute(
                        select(IdentityOutbox).where(IdentityOutbox.user_id == user_id)
                    )
                )
                .scalars()
                .all()
            )

        assert user.password_hash == "encoded-old-password"
        assert user.security_version == 4
        assert token.consumed_at is None
        assert stored_session.revoked_at is None
        assert events == []
    finally:
        await cleanup_reset_state(runtime_engine, user_id)


@pytest.mark.integration
async def test_refresh_racing_reset_cannot_leave_a_refreshable_session(
    runtime_engine: AsyncEngine,
) -> None:
    user_id, reset_id, session_ids = await create_reset_state(
        runtime_engine,
        active_session_count=1,
    )
    lifecycle = SqlAlchemySessionLifecycleRepository(create_session_factory(runtime_engine))
    try:
        reset_result, refresh_result = await asyncio.gather(
            reset_service(runtime_engine).reset(reset_command(reset_id)),
            lifecycle.rotate_refresh_token(
                presented_lookup_key=bytes([1]) * 32,
                replacement_lookup_key=b"n" * 32,
                rotated_at=NOW,
            ),
        )

        current_identity = await lifecycle.find_current_identity(
            SessionValidationClaims(
                user_id=user_id,
                session_id=session_ids[0],
                security_version=4,
            ),
            checked_at=NOW,
        )
        async with create_session_factory(runtime_engine)() as session:
            stored_session = await session.get(LoginSession, session_ids[0])

        assert reset_result is None
        assert refresh_result is None or refresh_result.session_id == session_ids[0]
        assert stored_session.revoked_at == NOW
        assert stored_session.revocation_reason == "password_reset"
        assert current_identity is None
    finally:
        await cleanup_reset_state(runtime_engine, user_id)
