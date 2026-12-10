"""Verify unique activity, concurrent validation, coverage and restricted grants."""

import asyncio
from datetime import UTC, date, datetime, timedelta
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import delete, func, insert, select, update
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.core.factory import create_app
from app.core.metrics import MetricPeriod
from app.modules.identity.metrics.models import ActivityCoverage, UserActivityDay
from app.modules.identity.metrics.repository import ActivityMetricRepository
from app.modules.identity.models import Session, User
from app.modules.identity.sessions.lifecycle import SessionValidationClaims
from app.modules.identity.sessions.repository import SqlAlchemySessionLifecycleRepository

pytestmark = pytest.mark.integration


async def test_unique_people_across_days_signins_and_revocation(runtime_engine, migration_engine):
    runtime = async_sessionmaker(runtime_engine, expire_on_commit=False)
    migration = async_sessionmaker(migration_engine, expire_on_commit=False)
    users = [uuid4(), uuid4()]
    cutoff = datetime(2025, 2, 1, 12, tzinfo=UTC)
    async with migration.begin() as session:
        original = await session.scalar(select(ActivityCoverage.started_at))
        await session.execute(update(ActivityCoverage).values(started_at=cutoff))
        await session.execute(
            insert(User),
            [dict(id=u, email=f"{u}@example.test", password_hash="test-only") for u in users],
        )
        dates = [
            (users[0], datetime(2025, 2, 1, 10, tzinfo=UTC)),
            (users[1], datetime(2025, 2, 1, 13, tzinfo=UTC)),
            (users[0], datetime(2025, 2, 2, 10, tzinfo=UTC)),
            (users[0], datetime(2025, 2, 2, 12, tzinfo=UTC)),
        ]
        await session.execute(
            insert(Session),
            [
                dict(
                    id=uuid4(),
                    user_id=u,
                    refresh_token_hash=uuid4().bytes * 2,
                    created_at=at,
                    expires_at=at + timedelta(days=7),
                    revoked_at=at + timedelta(minutes=1),
                    revocation_reason="logout",
                )
                for u, at in dates
            ],
        )
        await session.execute(
            insert(UserActivityDay),
            [
                dict(user_id=users[0], day=date(2025, 2, 2)),
                dict(user_id=users[1], day=date(2025, 2, 2)),
                dict(user_id=users[0], day=date(2025, 2, 3)),
            ],
        )
        await session.execute(update(User).where(User.id == users[1]).values(status="suspended"))
    try:
        reader = ActivityMetricRepository(runtime)
        period = MetricPeriod(date(2025, 2, 1), date(2025, 2, 4), datetime.now(UTC))
        assert await reader.read_count(period) == (2, cutoff)
        assert await reader.daily_counts(period.start_date, period.end_date) == {
            date(2025, 2, 1): 1,
            date(2025, 2, 2): 2,
            date(2025, 2, 3): 1,
            date(2025, 2, 4): 0,
        }
        before = MetricPeriod(date(2025, 1, 1), date(2025, 1, 31), datetime.now(UTC))
        assert await reader.read_count(before) == (None, cutoff)
        assert await reader.daily_counts(before.start_date, before.end_date) == {}
    finally:
        async with migration.begin() as session:
            await session.execute(delete(UserActivityDay).where(UserActivityDay.user_id.in_(users)))
            await session.execute(delete(Session).where(Session.user_id.in_(users)))
            await session.execute(delete(User).where(User.id.in_(users)))
            await session.execute(update(ActivityCoverage).values(started_at=original))


async def test_concurrent_validations_deduplicate_without_accepting_rejected_sessions(
    runtime_engine, migration_engine
):
    runtime = async_sessionmaker(runtime_engine, expire_on_commit=False)
    migration = async_sessionmaker(migration_engine, expire_on_commit=False)
    user, denied_user = uuid4(), uuid4()
    now = datetime.now(UTC)
    session_ids = [uuid4(), uuid4()]
    async with migration.begin() as session:
        await session.execute(
            insert(User),
            [
                dict(id=u, email=f"{u}@example.test", password_hash="test-only")
                for u in [user, denied_user]
            ],
        )
        await session.execute(
            insert(Session),
            [
                dict(
                    id=sid,
                    user_id=user,
                    refresh_token_hash=uuid4().bytes * 2,
                    created_at=now,
                    expires_at=now + timedelta(days=7),
                )
                for sid in session_ids
            ],
        )
    try:
        repository = SqlAlchemySessionLifecycleRepository(runtime)
        identities = await asyncio.gather(
            *[
                repository.find_current_identity(
                    SessionValidationClaims(
                        user_id=user, session_id=session_ids[i % 2], security_version=1
                    ),
                    now,
                )
                for i in range(8)
            ]
        )
        assert all(identity.user_id == user for identity in identities)
        assert (
            await repository.find_current_identity(
                SessionValidationClaims(
                    user_id=denied_user, session_id=session_ids[0], security_version=1
                ),
                now,
            )
            is None
        )
        assert (
            await repository.find_current_identity(
                SessionValidationClaims(
                    user_id=user, session_id=session_ids[0], security_version=2
                ),
                now,
            )
            is None
        )
        async with runtime() as session:
            count = await session.scalar(
                select(func.count())
                .select_from(UserActivityDay)
                .where(UserActivityDay.user_id.in_([user, denied_user]))
            )
            assert count == 1
    finally:
        async with migration.begin() as session:
            await session.execute(
                delete(UserActivityDay).where(UserActivityDay.user_id.in_([user, denied_user]))
            )
            await session.execute(delete(Session).where(Session.user_id == user))
            await session.execute(delete(User).where(User.id.in_([user, denied_user])))


async def test_runtime_cannot_rewrite_coverage_or_delete_history(runtime_engine):
    for statement in [
        delete(ActivityCoverage),
        update(ActivityCoverage).values(started_at=datetime.now(UTC)),
        delete(UserActivityDay),
    ]:
        async with runtime_engine.connect() as connection:
            with pytest.raises(DBAPIError):
                await connection.execute(statement)
            await connection.rollback()


async def test_readiness_requires_coverage_even_with_current_revision(
    integration_database, migration_engine
):
    migration = async_sessionmaker(migration_engine, expire_on_commit=False)
    async with migration.begin() as session:
        original = await session.scalar(select(ActivityCoverage.started_at))
        await session.execute(delete(ActivityCoverage))
    app = create_app(integration_database.runtime)
    app.state.settings = integration_database.runtime
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            assert (await client.get("/readyz")).status_code == 503
    finally:
        async with migration.begin() as session:
            await session.execute(insert(ActivityCoverage).values(id=1, started_at=original))
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        assert (await client.get("/readyz")).status_code == 200


@pytest.mark.parametrize("kind", ["password", "pin", "google", "two_factor", "registration"])
async def test_signin_days_survive_credential_cleanup(kind, runtime_engine, migration_engine):
    from app.modules.identity.accounts.registration import NewRegistration
    from app.modules.identity.accounts.repository import SqlAlchemyRegistrationRepository
    from app.modules.identity.federation.repository import SqlAlchemyFederationUnitOfWork
    from app.modules.identity.models import Profile
    from app.modules.identity.pin.repository import SqlAlchemyPinUnitOfWork
    from app.modules.identity.sessions.login import NewSession
    from app.modules.identity.sessions.repository import SqlAlchemyLoginUnitOfWork
    from app.modules.identity.two_factor.repository import SqlAlchemyTwoFactorUnitOfWork

    runtime = async_sessionmaker(runtime_engine, expire_on_commit=False)
    migration = async_sessionmaker(migration_engine, expire_on_commit=False)
    user = uuid4()
    now = datetime.now(UTC)
    new_session = NewSession(uuid4(), user, uuid4().bytes * 2, now, now + timedelta(days=7))
    reader = ActivityMetricRepository(runtime)
    period = MetricPeriod(now.date(), now.date(), now + timedelta(seconds=10))
    before, _ = await reader.read_count(period)
    if kind != "registration":
        async with migration.begin() as session:
            await session.execute(
                insert(User).values(
                    id=user, email=f"{user}@example.test", password_hash="test-only"
                )
            )
    try:
        if kind == "registration":
            await SqlAlchemyRegistrationRepository(runtime).add(
                NewRegistration(
                    user_id=user,
                    display_name="Test",
                    email=f"{user}@example.test",
                    password_hash="test-only",
                    status="active",
                    security_version=1,
                    is_staff=False,
                    session=new_session,
                )
            )
        else:
            classes = {
                "password": SqlAlchemyLoginUnitOfWork,
                "pin": SqlAlchemyPinUnitOfWork,
                "google": SqlAlchemyFederationUnitOfWork,
                "two_factor": SqlAlchemyTwoFactorUnitOfWork,
            }
            async with classes[kind](runtime).transaction() as transaction:
                transaction.add_session(new_session)
        assert (await reader.read_count(period))[0] == before + 1
        async with runtime.begin() as session:
            await session.execute(delete(Session).where(Session.user_id == user))
        assert (await reader.read_count(period))[0] == before + 1
        async with runtime() as session:
            assert (
                await session.scalar(
                    select(UserActivityDay.user_id).where(UserActivityDay.user_id == user)
                )
                == user
            )
    finally:
        async with migration.begin() as session:
            await session.execute(delete(Session).where(Session.user_id == user))
            await session.execute(delete(Profile).where(Profile.user_id == user))
            await session.execute(delete(User).where(User.id == user))
            await session.execute(delete(UserActivityDay).where(UserActivityDay.user_id == user))
