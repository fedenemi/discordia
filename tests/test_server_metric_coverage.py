"""Keep unavailable history separate from zeros in server-owned join series."""

from datetime import UTC, date, datetime

from app.core.metrics import MetricPeriod
from app.modules.community.server_metrics import indicator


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
