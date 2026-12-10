from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from sqlalchemy import delete, insert, select, text, update
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.core.health import EXPECTED_DATABASE_REVISION
from app.modules.identity.federation.repository import SqlAlchemyFederationUnitOfWork
from app.modules.identity.federation.service import GoogleIdentity
from app.modules.identity.models import (
    FederatedIdentity,
    FederatedLoginAttempt,
    Profile,
    Session,
    User,
)
from app.modules.identity.sessions.login import NewSession

pytestmark = pytest.mark.integration


async def test_rollback_preserves_challenge_and_leaves_no_partial_account(runtime_engine):
    repository = SqlAlchemyFederationUnitOfWork(
        async_sessionmaker(runtime_engine, expire_on_commit=False)
    )
    now = datetime.now(UTC)
    nonce = uuid4().hex * 2
    user_id = uuid4()
    identity = GoogleIdentity(str(uuid4()), f"{user_id}@gmail.com", "Learner", True)
    await repository.create_challenge(nonce, now)
    with pytest.raises(RuntimeError):
        async with repository.transaction() as transaction:
            await transaction.create_account(user_id, identity)
            assert await transaction.link_identity(user_id, identity.subject)
            assert await transaction.consume_challenge(nonce, now)
            transaction.add_session(
                NewSession(uuid4(), user_id, b"a" * 32, now, now + timedelta(days=7))
            )
            raise RuntimeError("abort before commit")
    async with runtime_engine.begin() as db:
        assert await db.scalar(select(User.id).where(User.id == user_id)) is None
        assert (
            await db.scalar(
                select(FederatedIdentity.user_id).where(FederatedIdentity.user_id == user_id)
            )
            is None
        )
        assert (
            await db.scalar(
                select(FederatedLoginAttempt.nonce).where(FederatedLoginAttempt.nonce == nonce)
            )
            == nonce
        )
        await db.execute(delete(FederatedLoginAttempt).where(FederatedLoginAttempt.nonce == nonce))


async def test_identity_is_stable_and_challenge_can_be_consumed_only_once(
    runtime_engine, migration_engine
):
    repository = SqlAlchemyFederationUnitOfWork(
        async_sessionmaker(runtime_engine, expire_on_commit=False)
    )
    now = datetime.now(UTC)
    nonce = uuid4().hex * 2
    user_id = uuid4()
    identity = GoogleIdentity(str(uuid4()), f"{user_id}@gmail.com", "Learner", True)
    await repository.create_challenge(nonce, now)
    try:
        async with repository.transaction() as transaction:
            await transaction.create_account(user_id, identity)
            assert await transaction.link_identity(user_id, identity.subject)
            assert await transaction.consume_challenge(nonce, now)
            transaction.add_session(
                NewSession(uuid4(), user_id, uuid4().bytes * 2, now, now + timedelta(days=7))
            )
        account = await repository.find_account(identity.subject, "changed-email@gmail.com")
        assert account.user_id == user_id
        assert account.email == identity.email
        assert account.password_hash is None
        async with repository.transaction() as transaction:
            assert not await transaction.consume_challenge(nonce, now)
            assert not await transaction.link_identity(user_id, "another-google-account")
    finally:
        async with migration_engine.begin() as db:
            await db.execute(delete(Session).where(Session.user_id == user_id))
            await db.execute(delete(FederatedIdentity).where(FederatedIdentity.user_id == user_id))
            await db.execute(delete(Profile).where(Profile.user_id == user_id))
            await db.execute(delete(User).where(User.id == user_id))


async def test_schema_revision_and_orm_match(runtime_engine):
    async with runtime_engine.connect() as db:
        assert (
            await db.scalar(text("SELECT version_num FROM alembic_version"))
            == EXPECTED_DATABASE_REVISION
        )
        assert (
            await db.scalar(
                text(
                    "SELECT is_nullable FROM information_schema.columns "
                    "WHERE table_name='users' AND column_name='password_hash'"
                )
            )
            == "YES"
        )


async def test_downgrade_preserves_activity_history_and_existing_passwords(
    integration_database,
    runtime_engine,
    migration_engine,
):
    import subprocess
    import sys
    from pathlib import Path

    user_id = uuid4()
    async with runtime_engine.begin() as db:
        await db.execute(
            insert(User).values(id=user_id, email=f"{user_id}@gmail.com", password_hash=None)
        )
    command = [sys.executable, "-m", "alembic"]
    options = {
        "cwd": Path(__file__).parents[2],
        "env": integration_database.migration_environment(),
        "capture_output": True,
        "text": True,
        "timeout": 60,
    }
    try:
        rejected = subprocess.run([*command, "downgrade", "0001_identity_schema"], **options)
        assert rejected.returncode != 0
        assert "Global activity history must be preserved" in rejected.stderr
        async with runtime_engine.connect() as db:
            assert (
                await db.scalar(text("SELECT version_num FROM alembic_version"))
                == EXPECTED_DATABASE_REVISION
            )
            assert await db.scalar(select(User.id).where(User.id == user_id)) == user_id
        async with migration_engine.begin() as db:
            await db.execute(
                update(User)
                .where(User.id == user_id)
                .values(password_hash="retained-password-hash")
            )
        downgraded = subprocess.run([*command, "downgrade", "0001_identity_schema"], **options)
        assert downgraded.returncode != 0
        assert "Global activity history must be preserved" in downgraded.stderr
        upgraded = subprocess.run([*command, "upgrade", "head"], **options)
        assert upgraded.returncode == 0
        async with runtime_engine.connect() as db:
            assert (
                await db.scalar(select(User.password_hash).where(User.id == user_id))
                == "retained-password-hash"
            )
    finally:
        subprocess.run([*command, "upgrade", "head"], **options)
        async with migration_engine.begin() as db:
            await db.execute(delete(User).where(User.id == user_id))
