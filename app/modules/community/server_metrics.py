"""Own first-join history and server-administrator metric reads.

Membership incarnations can disappear; first joins deliberately survive departure.
The registry is written in the membership transaction, never by broker delivery.
Reads authorize and aggregate within one read-only snapshot. Coverage starts at
migration, so retained legacy facts suppress rejoins without claiming old totals.
"""

from datetime import date, datetime, timedelta
from uuid import UUID

from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.metrics import MetricPeriod
from app.db.transactions import read_only_repeatable_read
from app.modules.community.server_metrics_repository import read_join_days, read_membership_days
from app.modules.community.settings import require_settings_administrator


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
    new_members: ServerIndicator
    total_members: ServerIndicator


def indicator(period: MetricPeriod, coverage: datetime, counts: dict[date, int]) -> ServerIndicator:
    """Keep unknown days distinct from known zeros, including a partial cutover day."""
    daily = []
    for offset in range((period.end_date - period.start_date).days + 1):
        day = period.start_date + timedelta(days=offset)
        known = day >= coverage.date() and period.ends_at > coverage
        daily.append(
            DailyMetric(
                date=day,
                count=counts.get(day, 0) if known else None,
                complete=coverage <= MetricPeriod(day, day, period.as_of).starts_at,
            )
        )
    return ServerIndicator(
        count=sum(counts.values()) if period.ends_at > coverage else None,
        coverage_started_at=coverage,
        complete=coverage <= period.starts_at,
        daily=daily,
    )


async def read_server_metrics(
    session: AsyncSession, actor: UUID, server_id: UUID, period: MetricPeriod
) -> ServerMetricsResponse:
    """Authorize before metric lookup; departed users still contribute past joins.

    Current staff status and limited management grants confer no authority.
    Authorization and rows share one snapshot; a result is never a future lease.
    """
    async with read_only_repeatable_read(session):
        await require_settings_administrator(session, actor, server_id)
        coverage, counts = await read_join_days(session, server_id, period)
        membership_coverage, membership_counts = await read_membership_days(
            session, server_id, period
        )
        membership = indicator(period, membership_coverage, membership_counts)
        # Membership is a stock at the selected end date, never a sum of daily values.
        membership.count = membership.daily[-1].count
        return ServerMetricsResponse(
            server_id=server_id,
            start_date=period.start_date,
            end_date=period.end_date,
            as_of=period.as_of,
            new_members=indicator(period, coverage, counts),
            total_members=membership,
        )
