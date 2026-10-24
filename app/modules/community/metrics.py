"""Read global creation counts from Servers' retained community roots.

A suspension or terminal deletion does not undo creation. The existing creation
index bounds reads by UTC time without joining membership, channels, or other
services. Database sessions end before optional telemetry HTTP requests begin.
"""

from datetime import UTC, date, datetime, timedelta

from sqlalchemy import Date, cast, func, select
from sqlalchemy.exc import SQLAlchemyError

from app.core.metrics import MetricPeriod, MetricsUnavailable
from app.db.session import SessionFactory
from app.modules.community.models import Server


class ServerMetricRepository:
    """Read only this service's creation history with no domain-state filter."""

    def __init__(self, session_factory: SessionFactory) -> None:
        self._session_factory = session_factory

    async def read_count(self, period: MetricPeriod) -> tuple[int, None]:
        """Count committed roots, including suspended and deleted communities."""
        try:
            async with self._session_factory() as session:
                count = await session.scalar(
                    select(func.count())
                    .select_from(Server)
                    .where(
                        Server.created_at >= period.starts_at, Server.created_at < period.ends_at
                    )
                )
                return int(count or 0), None
        except SQLAlchemyError as error:
            raise MetricsUnavailable from error

    async def daily_counts(self, start: date, end: date) -> dict[date, int]:
        """Fill empty known days explicitly; server creation history predates rollout."""
        period = MetricPeriod(start, end, datetime.now(UTC))
        day = cast(func.timezone("UTC", Server.created_at), Date).label("day")
        try:
            async with self._session_factory() as session:
                rows = await session.execute(
                    select(day, func.count())
                    .where(
                        Server.created_at >= period.starts_at, Server.created_at < period.ends_at
                    )
                    .group_by(day)
                )
                counts = dict(rows.all())
        except SQLAlchemyError as error:
            raise MetricsUnavailable from error
        return {
            start + timedelta(days=i): int(counts.get(start + timedelta(days=i), 0))
            for i in range((end - start).days + 1)
        }
