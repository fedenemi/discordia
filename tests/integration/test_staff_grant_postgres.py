"""Prove the operator staff grant on PostgreSQL through the documented command."""

import asyncio
import subprocess
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from sqlalchemy import delete, insert, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.modules.identity.administration.grant_staff import run_grant
from app.modules.identity.models import AccountAction, IdentityOutbox, User
from app.modules.identity.models import Session as LoginSession
from app.modules.identity.sessions.lifecycle import SessionValidationClaims
from app.modules.identity.sessions.repository import (
    SqlAlchemyLoginUnitOfWork,
    SqlAlchemySessionLifecycleRepository,
)

pytestmark = pytest.mark.integration

COMMAND = "app.modules.identity.administration.grant_staff"


@pytest.fixture
async def member_account(runtime_engine, integration_database):
    """Create a non-staff account with audit history at its current version.

    The earlier action occupies security version 3, so a grant that reused the
    current version instead of advancing it would violate the audit uniqueness
    constraint. One session is open and one was already revoked by logout.
    """
    user_id = uuid4()
    email = f"{user_id}@example.test"
    session_ids = [uuid4(), uuid4()]
    hashes = [uuid4().bytes + uuid4().bytes for _ in session_ids]
    now = datetime.now(UTC)
    async with runtime_engine.begin() as connection:
        await connection.execute(
            insert(User).values(
                id=user_id,
                email=email,
                password_hash="test-only-hash",
                security_version=3,
                updated_at=now - timedelta(days=1),
            )
        )
        for index, session_id in enumerate(session_ids):
            await connection.execute(
                insert(LoginSession).values(
                    id=session_id,
                    user_id=user_id,
                    refresh_token_hash=hashes[index],
                    created_at=now - timedelta(hours=1),
                    expires_at=now + timedelta(days=1),
                    revoked_at=now if index else None,
                    revocation_reason="logout" if index else None,
                )
            )
        await connection.execute(
            insert(AccountAction).values(
                user_id=user_id,
                actor_user_id=None,
                origin="bootstrap",
                action="staff_revoked",
                security_version=3,
                created_at=now - timedelta(days=1),
            )
        )
    try:
        yield user_id, email, session_ids, hashes, now
    finally:
        # Runtime audit history is append-only. Only fixture cleanup uses the
        # migration identity, restricted to this test's disposable account ID.
        cleanup_engine = create_async_engine(
            integration_database.migration.url, hide_parameters=True
        )
        try:
            async with cleanup_engine.begin() as connection:
                for model in (IdentityOutbox, AccountAction, LoginSession):
                    await connection.execute(delete(model).where(model.user_id == user_id))
                await connection.execute(delete(User).where(User.id == user_id))
        finally:
            await cleanup_engine.dispose()


async def run_command(integration_database, email, **overrides):
    """Run the documented module as an operator would, with migration settings only."""
    return await asyncio.to_thread(
        subprocess.run,
        [sys.executable, "-m", COMMAND, email],
        cwd=Path(__file__).parents[2],
        env=integration_database.migration_environment() | overrides,
        capture_output=True,
        text=True,
        check=False,
        timeout=60,
    )


async def read_state(factory, user_id):
    async with factory() as session:
        user = await session.get(User, user_id)
        actions = (
            await session.scalars(
                select(AccountAction)
                .where(AccountAction.user_id == user_id)
                .order_by(AccountAction.security_version)
            )
        ).all()
        events = (
            await session.scalars(select(IdentityOutbox).where(IdentityOutbox.user_id == user_id))
        ).all()
    return user, actions, events


async def test_command_grants_once_and_a_repeat_changes_nothing(
    runtime_engine, integration_database, member_account
):
    user_id, email, session_ids, hashes, now = member_account
    factory = async_sessionmaker(runtime_engine, expire_on_commit=False)

    granted = await run_command(integration_database, f"  {email.upper()} ")
    assert granted.returncode == 0, granted.stderr
    assert f"Granted platform staff to account {user_id}" in granted.stdout
    assert "Revoked 1 open session(s)" in granted.stdout
    assert email not in granted.stdout + granted.stderr

    user, actions, events = await read_state(factory, user_id)
    assert user.is_staff is True and user.security_version == 4
    assert user.updated_at > now - timedelta(minutes=5)
    assert [(action.action, action.security_version) for action in actions] == [
        ("staff_revoked", 3),
        ("staff_granted", 4),
    ]
    assert actions[1].origin == "bootstrap" and actions[1].actor_user_id is None
    assert len(events) == 1 and events[0].event_type == "users.session_revoked.v1"
    assert events[0].payload["session_id"] == str(session_ids[0])
    async with factory() as session:
        opened = await session.get(LoginSession, session_ids[0])
        assert opened.revoked_at is not None and opened.revocation_reason == "staff_change"
        logged_out = await session.get(LoginSession, session_ids[1])
        assert logged_out.revoked_at == now and logged_out.revocation_reason == "logout"

    lifecycle = SqlAlchemySessionLifecycleRepository(factory)
    stale_claims = SessionValidationClaims(user_id, session_ids[0], 3)
    assert await lifecycle.find_current_identity(stale_claims, datetime.now(UTC)) is None
    assert await lifecycle.rotate_refresh_token(hashes[0], uuid4().bytes * 2, now) is None
    async with SqlAlchemyLoginUnitOfWork(factory).transaction() as transaction:
        candidate = await transaction.lock_authentication_candidate(user_id)
        assert candidate.is_staff is True and candidate.security_version == 4

    repeated = await run_command(integration_database, email)
    assert repeated.returncode == 0, repeated.stderr
    assert f"Account {user_id} is already platform staff" in repeated.stdout
    user, actions, events = await read_state(factory, user_id)
    assert user.security_version == 4 and len(actions) == 2 and len(events) == 1


async def test_parallel_grants_record_one_transition(
    runtime_engine, integration_database, member_account
):
    user_id, email, _, _, _ = member_account
    results = await asyncio.wait_for(
        asyncio.gather(
            run_grant(integration_database.migration, email),
            run_grant(integration_database.migration, email),
        ),
        timeout=10,
    )
    assert sorted(result.newly_granted for result in results) == [False, True]
    factory = async_sessionmaker(runtime_engine, expire_on_commit=False)
    user, actions, events = await read_state(factory, user_id)
    assert user.is_staff is True and user.security_version == 4
    assert [action.action for action in actions] == ["staff_revoked", "staff_granted"]
    assert len(events) == 1


async def test_unknown_email_fails_without_promoting_anyone(
    runtime_engine, integration_database, member_account
):
    user_id, _, _, _, _ = member_account
    missing = await run_command(integration_database, f"{uuid4()}@example.test")
    assert missing.returncode == 1 and missing.stdout == ""
    assert "No account is registered with that email" in missing.stderr
    factory = async_sessionmaker(runtime_engine, expire_on_commit=False)
    user, actions, events = await read_state(factory, user_id)
    assert user.is_staff is False and user.security_version == 3
    assert len(actions) == 1 and events == []


async def test_rejected_credentials_fail_as_a_database_error(integration_database, member_account):
    """PostgreSQL refuses the login itself, which must not look like an unknown account."""
    _, email, _, _, _ = member_account
    refused = await run_command(
        integration_database, email, DATABASE_MIGRATION_PASSWORD="test-only-wrong-password"
    )
    assert refused.returncode == 3 and refused.stdout == ""
    assert "The database did not confirm the grant" in refused.stderr
    assert "Traceback" not in refused.stderr
    assert integration_database.migration.database_migration_user not in refused.stderr
