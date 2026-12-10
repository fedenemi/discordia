"""Keep unavailable history separate from zeros in server-owned join series."""

from contextlib import asynccontextmanager
from datetime import UTC, date, datetime
from unittest.mock import AsyncMock
from uuid import uuid4

from app.core.metrics import MetricPeriod
from app.modules.community.server_metrics import indicator


async def test_membership_total_is_the_end_date_stock_never_the_sum(monkeypatch):
    from app.modules.community import server_metrics

    @asynccontextmanager
    async def snapshot(_session):
        yield

    start = date(2026, 1, 1)
    end = date(2026, 1, 3)
    coverage = datetime(2026, 1, 1, tzinfo=UTC)
    counts = {start: 100, date(2026, 1, 2): 103, end: 98}
    monkeypatch.setattr(server_metrics, "read_only_repeatable_read", snapshot)
    monkeypatch.setattr(server_metrics, "require_settings_administrator", AsyncMock())
    monkeypatch.setattr(server_metrics, "read_join_days", AsyncMock(return_value=(coverage, {})))
    monkeypatch.setattr(
        server_metrics, "read_membership_days", AsyncMock(return_value=(coverage, counts))
    )
    result = await server_metrics.read_server_metrics(
        object(), uuid4(), uuid4(), MetricPeriod(start, end, datetime(2026, 1, 4, tzinfo=UTC))
    )
    assert result.total_members.count == 98
    assert [day.count for day in result.total_members.daily] == [100, 103, 98]
    assert result.new_members.count == 0


def test_cutover_day_is_partial_and_previous_dates_remain_unknown():
    period = MetricPeriod(date(2026, 1, 1), date(2026, 1, 3), datetime(2026, 1, 4, tzinfo=UTC))
    result = indicator(period, datetime(2026, 1, 2, 12, tzinfo=UTC), {date(2026, 1, 3): 2})
    assert result.count == 2
    assert not result.complete
    assert [(day.count, day.complete) for day in result.daily] == [
        (None, False),
        (0, False),
        (2, True),
    ]


def test_wholly_unknown_period_is_not_reported_as_an_empty_community():
    period = MetricPeriod(date(2026, 1, 1), date(2026, 1, 1), datetime(2026, 1, 4, tzinfo=UTC))
    result = indicator(period, datetime(2026, 1, 2, tzinfo=UTC), {})
    assert result.count is None
    assert result.daily[0].count is None
    assert not result.complete
