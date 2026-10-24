"""Persist content-free server activity and message totals in Communications.

Activity is a distinct user/day fact, not a socket or delivery counter. Every
standalone observation writes the existing server fence in its transaction so
terminal deletion cannot be followed by recreated metric rows. Send counters and
author activity share the existing message transaction instead of broker delivery.
"""

import asyncio
from datetime import UTC, date, datetime, time, timedelta
from uuid import UUID

from bson.int64 import Int64
from pydantic import BaseModel, Field
from pymongo.errors import DuplicateKeyError, OperationFailure
from pymongo.read_concern import ReadConcern
from pymongo.write_concern import WriteConcern

from app.core.metrics import MetricPeriod, MetricsUnavailable
from app.modules.messages.metrics import DAYS_COLLECTION, ConcurrentMetricDay
from app.modules.messages.server_deletion_repository import ServerDeletionRepository

SERVER_DAYS = "server_metric_days"
ACTIVITY = "server_activity_days"
STATE = "server_metrics_state"


class DailyMetric(BaseModel):
    date: date
    count: int | None = Field(ge=0)
    complete: bool


class ServerIndicator(BaseModel):
    count: int | None = Field(ge=0)
    coverage_started_at: datetime
    complete: bool
    daily: list[DailyMetric]


class ServerMetricsResponse(BaseModel):
    server_id: UUID
    start_date: date
    end_date: date
    as_of: datetime
    active_members: ServerIndicator
    messages_sent: ServerIndicator


def indicator(
    period: MetricPeriod, coverage: datetime, counts: dict, total: int
) -> ServerIndicator:
    """Preserve unknown history and period uniqueness independently of daily counts."""
    daily = []
    for offset in range((period.end_date - period.start_date).days + 1):
        day = period.start_date + timedelta(days=offset)
        daily.append(
            DailyMetric(
                date=day,
                count=counts.get(day, 0)
                if day >= coverage.date() and period.ends_at > coverage
                else None,
                complete=coverage <= datetime.combine(day, time.min, UTC),
            )
        )
    return ServerIndicator(
        count=total if period.ends_at > coverage else None,
        coverage_started_at=coverage,
        complete=coverage <= period.starts_at,
        daily=daily,
    )


async def stage_activity(database, session, server_id: UUID, user_id: UUID, now: datetime) -> None:
    """Upsert a user/day fact inside the caller's already fenced transaction.

    No client can select another user or a historical date. The compound unique
    index prevents devices, retries and service replicas from multiplying activity.
    """
    day = datetime.combine(now.date(), time.min, UTC)
    await database[ACTIVITY].update_one(
        {"server_id": server_id, "user_id": user_id, "day": day},
        {"$setOnInsert": {"server_id": server_id, "user_id": user_id, "day": day}},
        upsert=True,
        session=session,
    )


async def stage_message_metrics(database, session, command, message_time, observed_at) -> None:
    """Commit both global/server send totals and author activity with the message.

    A first-insert race requests the same bounded transaction retry as DIS-88;
    failed attempts leave none of these facts behind. Publication and scoped
    channel purges cannot increment or decrement these counters.
    """
    day = datetime.combine(message_time.date(), time.min, UTC)
    try:
        await database[DAYS_COLLECTION].update_one(
            {"_id": day}, {"$inc": {"messages_sent": Int64(1)}}, upsert=True, session=session
        )
        await database[SERVER_DAYS].update_one(
            {"server_id": command.server_id, "day": day},
            {"$inc": {"messages_sent": Int64(1)}},
            upsert=True,
            session=session,
        )
        await stage_activity(database, session, command.server_id, command.author_id, observed_at)
    except DuplicateKeyError as error:
        raise ConcurrentMetricDay from error


class ServerMetricRepository:
    """Own bounded majority reads and short, deletion-fenced observation writes."""

    def __init__(self, database, client):
        self.database = database
        self.client = client
        self.fence = ServerDeletionRepository(database, client)

    async def record_activity(self, server_id: UUID, user_id: UUID) -> None:
        """Retry transaction conflicts, preserving cancellation and terminal fences.

        Authorization is a caller precondition. Each attempt uses the server clock;
        a failed transaction cannot leave a partial observation behind.
        """
        for attempt in range(5):
            try:
                async with (
                    self.client.start_session() as session,
                    await session.start_transaction(
                        read_concern=ReadConcern("snapshot"), write_concern=WriteConcern("majority")
                    ),
                ):
                    now = datetime.now(UTC)
                    await self.fence.touch(session, server_id, now)
                    await stage_activity(self.database, session, server_id, user_id, now)
                return
            except (DuplicateKeyError, OperationFailure) as exc:
                if not isinstance(exc, DuplicateKeyError) and not exc.has_error_label(
                    "TransientTransactionError"
                ):
                    raise
                if attempt == 4:
                    raise
                await asyncio.sleep(0.05 * (attempt + 1))

    async def read(self, server_id: UUID, period: MetricPeriod) -> ServerMetricsResponse:
        """Aggregate users in MongoDB; no user arrays cross the service boundary.

        Daily values and period totals share a primary snapshot. The facet counts
        distinct users across the whole period rather than adding daily uniques.
        Output stays bounded to ninety days and database work has a read deadline.
        """
        async with (
            self.client.start_session() as session,
            await session.start_transaction(read_concern=ReadConcern("snapshot")),
        ):
            state = await self.database[STATE].find_one({"_id": "server"}, session=session)
            if state is None:
                raise MetricsUnavailable
            coverage = state["started_at"].replace(tzinfo=UTC)
            counts, unique = await self._active_counts(server_id, period, session)
            rows = (
                await self.database[SERVER_DAYS]
                .find(
                    {
                        "server_id": server_id,
                        "day": {"$gte": period.starts_at, "$lt": period.ends_at},
                    },
                    session=session,
                )
                .to_list(length=90)
            )
        messages = {row["day"].date(): int(row["messages_sent"]) for row in rows}
        return ServerMetricsResponse(
            server_id=server_id,
            start_date=period.start_date,
            end_date=period.end_date,
            as_of=period.as_of,
            active_members=indicator(period, coverage, counts, unique),
            messages_sent=indicator(period, coverage, messages, sum(messages.values())),
        )

    async def _active_counts(self, server_id, period, session) -> tuple[dict, int]:
        """Keep deduplication and grouping inside an indexed server/date scan."""
        cursor = await self.database[ACTIVITY].aggregate(
            [
                {
                    "$match": {
                        "server_id": server_id,
                        "day": {"$gte": period.starts_at, "$lt": period.ends_at},
                    }
                },
                {
                    "$facet": {
                        "days": [{"$group": {"_id": "$day", "count": {"$sum": 1}}}],
                        "users": [{"$group": {"_id": "$user_id"}}, {"$count": "count"}],
                    }
                },
            ],
            session=session,
            maxTimeMS=4000,
        )
        result = (await cursor.to_list(length=1))[0]
        return (
            {row["_id"].date(): row["count"] for row in result["days"]},
            result["users"][0]["count"] if result["users"] else 0,
        )
