"""Read exact unique-user indicators without copying identity into analytics.

Sessions persist successful sign-ins for every authentication method; accepted
validations add a daily activity row. Their union deduplicates users over the
whole selected interval, independently of later suspension or session revocation.
New sign-ins also materialize a daily row in their transaction, so credential
retention does not erase observed participation. Session rows supply overlapping
sign-in facts while they remain available.
"""

from datetime import UTC, date, datetime, timedelta

from sqlalchemy import Date, cast, distinct, func, select, union
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.metrics import MetricPeriod, MetricsUnavailable
from app.db.session import SessionFactory
from app.modules.identity.metrics.models import ActivityCoverage, UserActivityDay
from app.modules.identity.models import Session as LoginSession
from app.modules.identity.sessions.login import NewSession


async def record_signin_day(session: AsyncSession, signin: NewSession | None) -> None:
    """Materialize sign-in participation before the owning auth transaction commits.

    All authentication methods use the same rule. A pending first-factor challenge
    creates no session and no activity. Flush/insert and day persistence share the
    caller's transaction: neither a failed login nor a rollback can leave activity.
    Durable days survive the credential-retention purge without retaining a secret.
    """
    if signin is None:
        return
    coverage = await session.scalar(select(ActivityCoverage.started_at))
    if coverage is None:
        raise MetricsUnavailable
    if signin.created_at >= coverage:
        await session.execute(
            insert(UserActivityDay)
            .values(day=signin.created_at.astimezone(UTC).date(), user_id=signin.user_id)
            .on_conflict_do_nothing()
        )


def _activity_query(period: MetricPeriod, coverage: datetime):
    """Union successful sign-ins and validated days within known rollout coverage."""
    lower = max(period.starts_at, coverage)
    upper_day = (period.ends_at - timedelta(microseconds=1)).date()
    activity = select(UserActivityDay.user_id, UserActivityDay.day).where(
        UserActivityDay.day >= lower.date(), UserActivityDay.day <= upper_day
    )
    signins = select(
        LoginSession.user_id,
        cast(func.timezone("UTC", LoginSession.created_at), Date).label("day"),
    ).where(LoginSession.created_at >= lower, LoginSession.created_at < period.ends_at)
    return union(activity, signins).subquery()


class ActivityMetricRepository:
    """Own short, bounded PostgreSQL snapshots; release them before telemetry I/O."""

    def __init__(self, session_factory: SessionFactory) -> None:
        self._session_factory = session_factory

    async def read_count(self, period: MetricPeriod) -> tuple[int | None, datetime]:
        """Count a person once across the entire period, including revoked sign-ins."""
        try:
            async with self._session_factory() as session:
                coverage = await session.scalar(select(ActivityCoverage.started_at))
                if coverage is None:
                    raise MetricsUnavailable
                if period.ends_at <= coverage:
                    return None, coverage
                people = _activity_query(period, coverage)
                count = await session.scalar(select(func.count(distinct(people.c.user_id))))
                return int(count or 0), coverage
        except SQLAlchemyError as error:
            raise MetricsUnavailable from error

    async def daily_counts(self, start: date, end: date) -> dict[date, int]:
        """Produce daily distinct counts; never export an untracked day as zero."""
        period = MetricPeriod(start, end, datetime.now(UTC))
        try:
            async with self._session_factory() as session:
                coverage = await session.scalar(select(ActivityCoverage.started_at))
                if coverage is None:
                    raise MetricsUnavailable
                if period.ends_at <= coverage:
                    return {}
                people = _activity_query(period, coverage)
                rows = await session.execute(
                    select(people.c.day, func.count(distinct(people.c.user_id))).group_by(
                        people.c.day
                    )
                )
                counts = dict(rows.all())
        except SQLAlchemyError as error:
            raise MetricsUnavailable from error
        first = max(start, coverage.date())
        return {
            first + timedelta(days=i): int(counts.get(first + timedelta(days=i), 0))
            for i in range((end - first).days + 1)
        }
