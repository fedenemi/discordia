"""Prove serialized reactivation, rollback and old-credential rejection on PostgreSQL."""

import asyncio
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from sqlalchemy import delete, insert, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.modules.identity.administration.repository import SqlAlchemyAccountReactivationRepository
from app.modules.identity.administration.service import AdministrativeActor, reactivate_account
from app.modules.identity.models import AccountAction, IdentityOutbox, User
from app.modules.identity.models import Session as LoginSession
from app.modules.identity.sessions.lifecycle import SessionValidationClaims
from app.modules.identity.sessions.login import NewSession
from app.modules.identity.sessions.repository import (
    SqlAlchemyLoginUnitOfWork,
    SqlAlchemySessionLifecycleRepository,
)

pytestmark = pytest.mark.integration


@pytest.fixture
async def suspended_account(runtime_engine, integration_database):
    actor_id, target_id = uuid4(), uuid4()
    session_ids = [uuid4(), uuid4()]
    hashes = [uuid4().bytes + uuid4().bytes for _ in session_ids]
    now = datetime.now(UTC)
    async with runtime_engine.begin() as connection:
        for user_id, status, staff in [(actor_id, "active", True), (target_id, "suspended", False)]:
            await connection.execute(
                insert(User).values(
                    id=user_id,
                    email=f"{user_id}@example.test",
                    password_hash="test-only-hash",
                    status=status,
                    is_staff=staff,
                    security_version=5,
                )
            )
        for index, session_id in enumerate(session_ids):
            await connection.execute(
                insert(LoginSession).values(
                    id=session_id,
                    user_id=target_id,
                    refresh_token_hash=hashes[index],
                    created_at=now - timedelta(hours=1),
                    expires_at=now + timedelta(days=1),
                    revoked_at=now if index else None,
                    revocation_reason="logout" if index else None,
                )
            )
        await connection.execute(
            insert(AccountAction).values(
                user_id=target_id,
                actor_user_id=actor_id,
                origin="staff",
                action="suspended",
                security_version=5,
            )
        )
    try:
        yield actor_id, target_id, session_ids, hashes, now
    finally:
        # Runtime audit history is append-only. Only fixture cleanup uses the
        # migration identity, restricted to this test's disposable account IDs.
        cleanup_engine = create_async_engine(
            integration_database.migration.url, hide_parameters=True
        )
        try:
            async with cleanup_engine.begin() as connection:
                for model in (IdentityOutbox, AccountAction, LoginSession):
                    await connection.execute(delete(model).where(model.user_id == target_id))
                # The staff cue for a reactivation is owned by the acting staff account.
                await connection.execute(
                    delete(IdentityOutbox).where(IdentityOutbox.user_id == actor_id)
                )
                await connection.execute(delete(User).where(User.id.in_([actor_id, target_id])))
        finally:
            await cleanup_engine.dispose()


async def perform_reactivation(factory, actor_id, target_id):
    async with factory() as session:
        await reactivate_account(
            SqlAlchemyAccountReactivationRepository(session),
            AdministrativeActor(actor_id, True),
            target_id,
        )


async def test_parallel_reactivation_is_once_and_old_credentials_remain_invalid(
    runtime_engine, suspended_account
):
    actor_id, target_id, session_ids, hashes, now = suspended_account
    factory = async_sessionmaker(runtime_engine, expire_on_commit=False)
    await asyncio.wait_for(
        asyncio.gather(
            perform_reactivation(factory, actor_id, target_id),
            perform_reactivation(factory, actor_id, target_id),
        ),
        timeout=5,
    )
    async with factory() as session:
        user = await session.get(User, target_id)
        assert user.status == "active" and user.security_version == 6
        actions = (
            await session.scalars(
                select(AccountAction)
                .where(AccountAction.user_id == target_id)
                .order_by(AccountAction.security_version)
            )
        ).all()
        assert [action.action for action in actions] == ["suspended", "reactivated"]
        assert actions[1].actor_user_id == actor_id and actions[1].security_version == 6
        old_logout = await session.get(LoginSession, session_ids[1])
        assert old_logout.revoked_at == now and old_logout.revocation_reason == "logout"
        remaining = await session.get(LoginSession, session_ids[0])
        assert remaining.revoked_at is not None and remaining.revocation_reason == "suspension"
        events = (
            await session.scalars(select(IdentityOutbox).where(IdentityOutbox.user_id == target_id))
        ).all()
        assert len(events) == 1 and events[0].event_type == "users.session_revoked.v1"
        assert events[0].payload["session_id"] == str(session_ids[0])
    lifecycle = SqlAlchemySessionLifecycleRepository(factory)
    claims = SessionValidationClaims(target_id, session_ids[0], 5)
    assert await lifecycle.find_current_identity(claims, now) is None
    assert await lifecycle.rotate_refresh_token(hashes[0], uuid4().bytes * 2, now) is None


async def test_audit_failure_rolls_back_state_sessions_and_outbox(
    runtime_engine, suspended_account
):
    _, target_id, session_ids, _, _ = suspended_account
    factory = async_sessionmaker(runtime_engine, expire_on_commit=False)
    with pytest.raises(IntegrityError):
        await perform_reactivation(factory, uuid4(), target_id)
    async with factory() as session:
        user = await session.get(User, target_id)
        assert user.status == "suspended" and user.security_version == 5
        assert (await session.get(LoginSession, session_ids[0])).revoked_at is None
        assert (
            list(
                await session.scalars(
                    select(IdentityOutbox).where(IdentityOutbox.user_id == target_id)
                )
            )
            == []
        )
        assert list(
            await session.scalars(
                select(AccountAction.action).where(AccountAction.user_id == target_id)
            )
        ) == ["suspended"]


@pytest.mark.parametrize("operation", ["refresh", "login"])
async def test_session_operation_waits_for_transition_and_retry_preserves_new_login(
    runtime_engine, suspended_account, monkeypatch, operation
):
    actor_id, target_id, _, hashes, now = suspended_account
    factory = async_sessionmaker(runtime_engine, expire_on_commit=False)
    locked, attempted = asyncio.Event(), asyncio.Event()
    original_activate = SqlAlchemyAccountReactivationRepository.activate_account

    async def paused_activate(repository, user_id, changed_at):
        locked.set()
        await asyncio.wait_for(attempted.wait(), timeout=2)
        await original_activate(repository, user_id, changed_at)

    monkeypatch.setattr(
        SqlAlchemyAccountReactivationRepository, "activate_account", paused_activate
    )
    new_session_id = uuid4()

    async def session_operation():
        await asyncio.wait_for(locked.wait(), timeout=2)
        attempted.set()
        if operation == "refresh":
            lifecycle = SqlAlchemySessionLifecycleRepository(factory)
            return await lifecycle.rotate_refresh_token(hashes[0], uuid4().bytes * 2, now)
        async with SqlAlchemyLoginUnitOfWork(factory).transaction() as transaction:
            account = await transaction.lock_authentication_candidate(target_id)
            assert account.status == "active" and account.security_version == 6
            transaction.add_session(
                NewSession(
                    new_session_id, target_id, uuid4().bytes * 2, now, now + timedelta(days=1)
                )
            )
        return new_session_id

    _, result = await asyncio.wait_for(
        asyncio.gather(perform_reactivation(factory, actor_id, target_id), session_operation()),
        timeout=5,
    )
    assert result == (None if operation == "refresh" else new_session_id)
    await perform_reactivation(factory, actor_id, target_id)
    if operation == "login":
        async with factory() as session:
            assert (await session.get(LoginSession, new_session_id)).revoked_at is None
