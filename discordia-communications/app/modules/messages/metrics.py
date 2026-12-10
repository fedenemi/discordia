"""Own content-free global send counts that survive community history deletion.

Message creation increments the day's row in its existing MongoDB transaction.
There is no event consumer or process-local counter to duplicate on retry. This
collection has no server/channel identifiers and is never part of scoped purges.
"""

from datetime import UTC, date, datetime, time, timedelta

from bson.int64 import Int64
from pymongo.asynchronous.database import AsyncDatabase
from pymongo.errors import PyMongoError

from app.core.metrics import MetricPeriod, MetricsUnavailable

DAYS_COLLECTION = "usage_metric_days"
STATE_COLLECTION = "usage_metrics_state"


async def stage_global_send_count(database, session, created_at: datetime) -> None:
    """Count a new channel or direct send inside its owning message transaction.

    Call only after resolving idempotent attempts. Counter writes must roll back
    with message insertion; callers retry unique first-day races with that same
    operation and never increment on publication, edits, deletes or replay.
    """
    day = datetime.combine(created_at.date(), time.min, UTC)
    await database[DAYS_COLLECTION].update_one(
        {"_id": day}, {"$inc": {"messages_sent": Int64(1)}}, upsert=True, session=session
    )


class ConcurrentMetricDay(Exception):
    """Retry a transaction that lost the unique first-insert race for a UTC day."""


class MessageMetricRepository:
    """Read at most 90 counter rows from the service's majority-read database."""

    def __init__(self, database: AsyncDatabase) -> None:
        self._database = database

    async def _coverage(self) -> datetime:
        """Require persisted coverage even when the platform has never sent a message."""
        state = await self._database[STATE_COLLECTION].find_one({"_id": "platform"})
        if state is None:
            raise MetricsUnavailable
        return state["started_at"].replace(tzinfo=UTC)

    async def read_count(self, period: MetricPeriod) -> tuple[int | None, datetime]:
        """Read only tracked days; an unknown whole interval returns no count."""
        try:
            coverage = await self._coverage()
            if period.ends_at <= coverage:
                return None, coverage
            rows = await self._read_days(max(period.start_date, coverage.date()), period.end_date)
            return sum(rows.values()), coverage
        except PyMongoError as error:
            raise MetricsUnavailable from error

    async def _read_days(self, start: date, end: date) -> dict[date, int]:
        """Bound the indexed _id date scan and avoid retaining any message identifiers."""
        cursor = self._database[DAYS_COLLECTION].find(
            {
                "_id": {
                    "$gte": datetime.combine(start, time.min, UTC),
                    "$lt": datetime.combine(end + timedelta(days=1), time.min, UTC),
                }
            }
        )
        rows = await cursor.to_list(length=90)
        return {row["_id"].date(): int(row["messages_sent"]) for row in rows}

    async def daily_counts(self, start: date, end: date) -> dict[date, int]:
        """Export zeros only after coverage starts; the first day may be partial."""
        try:
            coverage = await self._coverage()
            first = max(start, coverage.date())
            if first > end:
                return {}
            counts = await self._read_days(first, end)
        except PyMongoError as error:
            raise MetricsUnavailable from error
        return {
            first + timedelta(days=i): counts.get(first + timedelta(days=i), 0)
            for i in range((end - first).days + 1)
        }
