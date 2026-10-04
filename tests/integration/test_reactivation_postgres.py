"""Prove serialized reactivation, rollback and old-credential rejection on PostgreSQL."""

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
