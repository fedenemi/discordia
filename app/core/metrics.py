"""Define the bounded UTC period and staff-only global metric read contract.

Owning repositories calculate only their own indicator. Coverage belongs to stored
rollout state, so an unknown historical interval never becomes an invented zero.
Separate services do not promise one cross-database snapshot.
"""

import asyncio
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from typing import Protocol

from pydantic import BaseModel, Field

METRIC_READ_TIMEOUT_SECONDS = 5


class InvalidMetricPeriod(Exception):
    """Reject reversed, future, or more than 90 inclusive UTC dates."""


class MetricStaffRequired(Exception):
    """Reject a caller without current Gateway-confirmed global staff authority."""


class MetricsUnavailable(Exception):
    """Translate persistence failures without exposing database/provider details."""


@dataclass(frozen=True)
class MetricPeriod:
    """Keep date bounds and observation time together across one owner read."""

    start_date: date
    end_date: date
    as_of: datetime

    @classmethod
    def resolve(cls, start_date: date | None, end_date: date | None) -> "MetricPeriod":
        """Default to seven UTC days and reject ranges outside the bounded contract."""
        now = datetime.now(UTC)
        end = end_date or now.date()
        if start_date is None and end < date.min + timedelta(days=6):
            raise InvalidMetricPeriod
        start = start_date or end - timedelta(days=6)
        if start > end or end > now.date() or (end - start).days >= 90:
            raise InvalidMetricPeriod
        return cls(start, end, now)

    @property
    def starts_at(self) -> datetime:
        return datetime.combine(self.start_date, time.min, UTC)

    @property
    def ends_at(self) -> datetime:
        return min(datetime.combine(self.end_date + timedelta(days=1), time.min, UTC), self.as_of)


class MetricResponse(BaseModel):
    start_date: date
    end_date: date
    count: int | None = Field(ge=0)
    as_of: datetime
    coverage_started_at: datetime | None
    complete: bool


class MetricReader(Protocol):
    """Read a count and its persisted coverage from the owning service only."""

    async def read_count(self, period: MetricPeriod) -> tuple[int | None, datetime | None]: ...


async def read_metric(
    reader: MetricReader, is_staff: bool, start_date: date | None, end_date: date | None
) -> MetricResponse:
    """Authorize before persistence, retaining partial coverage rather than extrapolating.

    A null count means the whole interval predates tracking. An overlapping interval
    contains only observed activity and is explicitly incomplete. Daily unique-user
    values must not be summed to manufacture a period-wide unique-user count.
    """
    if not is_staff:
        raise MetricStaffRequired
    period = MetricPeriod.resolve(start_date, end_date)
    try:
        async with asyncio.timeout(METRIC_READ_TIMEOUT_SECONDS):
            count, coverage = await reader.read_count(period)
    except TimeoutError as error:
        raise MetricsUnavailable from error
    return MetricResponse(
        start_date=period.start_date,
        end_date=period.end_date,
        count=count,
        as_of=period.as_of,
        coverage_started_at=coverage,
        complete=coverage is None or coverage <= period.starts_at,
    )
