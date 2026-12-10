"""Exercise shared period, staff, coverage and optional telemetry behavior."""

import asyncio
import json
from datetime import UTC, date, datetime, timedelta
from unittest.mock import AsyncMock

import httpx
import pytest

from app.core import metrics
from app.core.factory import create_app
from app.core.metrics import InvalidMetricPeriod, MetricPeriod, MetricStaffRequired, read_metric
from app.integrations.datadog import DatadogSettings, datadog_exporter, publish_daily_gauges
from app.modules.identity.metrics.repository import ActivityMetricRepository as OwnerRepository

NOW = datetime(2026, 10, 24, 12, tzinfo=UTC)


class FrozenDatetime(datetime):
    @classmethod
    def now(cls, tz=None):
        return NOW


@pytest.fixture
def frozen_time(monkeypatch):
    monkeypatch.setattr(metrics, "datetime", FrozenDatetime)


def test_utc_defaults_and_exact_ninety_day_limit(frozen_time):
    period = MetricPeriod.resolve(None, None)
    assert (period.start_date, period.end_date) == (date(2026, 10, 18), date(2026, 10, 24))
    assert period.starts_at == datetime(2026, 10, 18, tzinfo=UTC)
    assert period.ends_at == NOW
    assert MetricPeriod.resolve(date(2026, 7, 27), date(2026, 10, 24))


@pytest.mark.parametrize(
    "start,end",
    [
        (date(2026, 10, 25), date(2026, 10, 25)),
        (date(2026, 10, 24), date(2026, 10, 23)),
        (date(2026, 7, 26), date(2026, 10, 24)),
    ],
)
def test_invalid_ranges_are_rejected(frozen_time, start, end):
    with pytest.raises(InvalidMetricPeriod):
        MetricPeriod.resolve(start, end)


async def test_authorize_before_any_read_or_range_resolution():
    reader = AsyncMock()
    with pytest.raises(MetricStaffRequired):
        await read_metric(reader, False, None, None)
    reader.read_count.assert_not_awaited()


@pytest.mark.parametrize(
    "count,coverage,complete",
    [
        (0, None, True),
        (7, NOW - timedelta(days=1), False),
        (None, NOW, False),
        (4, NOW - timedelta(days=20), True),
    ],
)
async def test_coverage_is_not_fabricated(frozen_time, count, coverage, complete):
    reader = AsyncMock()
    reader.read_count.return_value = count, coverage
    result = await read_metric(reader, True, None, None)
    assert (result.count, result.coverage_started_at, result.complete) == (
        count,
        coverage,
        complete,
    )


async def test_repeated_gauges_have_stable_day_keys_and_no_identifying_tags():
    payloads = []

    def transport(request):
        assert request.headers["DD-API-KEY"] == "test-intake-key"
        payloads.append(json.loads(request.content))
        return httpx.Response(202, json={})

    today = datetime.now(UTC).date()
    source = AsyncMock(return_value={today: 3, today - timedelta(days=1): 0})
    settings = DatadogSettings(_env_file=None, api_key="test-intake-key")
    async with httpx.AsyncClient(transport=httpx.MockTransport(transport)) as client:
        for _ in range(2):
            await publish_daily_gauges(
                client, settings, source, "discordia.usage.test", "owner", "test"
            )
    assert payloads[0] == payloads[1]
    series = payloads[0]["series"][0]
    assert series["tags"] == ["service:owner", "env:test"]
    assert series["type"] == 3
    assert series["points"][-1] == {
        "timestamp": int(datetime.combine(today, datetime.min.time(), UTC).timestamp()),
        "value": 3,
    }
    source.assert_awaited_with(today - timedelta(days=89), today)


async def test_disabled_export_opens_no_background_source():
    source = AsyncMock()
    async with datadog_exporter(DatadogSettings(_env_file=None), source, "metric", "owner", "test"):
        await asyncio.sleep(0)
    source.assert_not_awaited()


async def test_export_failure_is_isolated_and_does_not_log_provider_details(caplog):
    entered = asyncio.Event()

    async def source(*_args):
        entered.set()
        raise RuntimeError("sensitive-provider-details")

    async with datadog_exporter(
        DatadogSettings(api_key="test-key"), source, "metric", "owner", "test"
    ):
        await asyncio.wait_for(entered.wait(), 1)
        await asyncio.sleep(0)
    assert "RuntimeError" in caplog.text
    assert "sensitive-provider-details" not in caplog.text


async def test_export_cancellation_releases_a_pending_source():
    entered, cancelled = asyncio.Event(), asyncio.Event()

    async def source(*_args):
        entered.set()
        try:
            await asyncio.Event().wait()
        finally:
            cancelled.set()

    async with datadog_exporter(
        DatadogSettings(api_key="test-key"), source, "metric", "owner", "test"
    ):
        await asyncio.wait_for(entered.wait(), 1)
    assert cancelled.is_set()


@pytest.mark.parametrize(
    "staff,expected", [("false", 403), ("true", 200), ("TRUE", 401), (None, 401)]
)
async def test_metric_http_authority_and_contract(settings, monkeypatch, staff, expected):
    app = create_app(settings)
    app.state.session_factory = None
    app.state.mongo_database = None
    app.state.settings = settings
    read = AsyncMock(return_value=(42, None))
    monkeypatch.setattr(OwnerRepository, "read_count", read)
    headers = {"X-Discordia-User-Id": "00000000-0000-4000-8000-000000000001"}
    if staff is not None:
        headers["X-Discordia-Is-Staff"] = staff
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get("/api/v1/users/admin/metrics", headers=headers)
    assert response.status_code == expected
    if expected == 200:
        assert response.json()["count"] == 42
        assert response.headers["Cache-Control"] == "no-store"
    else:
        read.assert_not_awaited()


async def test_duplicate_staff_headers_cannot_authorize(settings, monkeypatch):
    app = create_app(settings)
    read = AsyncMock()
    monkeypatch.setattr(OwnerRepository, "read_count", read)
    headers = [
        ("X-Discordia-User-Id", "00000000-0000-4000-8000-000000000001"),
        ("X-Discordia-Is-Staff", "false"),
        ("X-Discordia-Is-Staff", "true"),
    ]
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get("/api/v1/users/admin/metrics", headers=headers)
    assert response.status_code == 401
    read.assert_not_awaited()


async def test_metric_read_deadline_is_a_safe_availability_failure(monkeypatch):
    monkeypatch.setattr(metrics, "METRIC_READ_TIMEOUT_SECONDS", 0.01)

    class SlowReader:
        async def read_count(self, _period):
            await asyncio.Event().wait()

    with pytest.raises(metrics.MetricsUnavailable):
        await read_metric(SlowReader(), True, None, None)


@pytest.mark.parametrize("environment", ["production", "render", "staging", "test"])
def test_local_emulator_is_rejected_outside_development(settings, environment):
    values = settings.model_dump(exclude={"environment"})
    values["datadog"]["local_emulator_enabled"] = True
    with pytest.raises(ValueError, match="only in development"):
        settings.__class__(**values, ENVIRONMENT=environment)


async def test_local_export_uses_fixed_intake_and_real_source_contract():
    today = datetime.now(UTC).date()
    source = AsyncMock(return_value={today: 7})

    def transport(request):
        assert str(request.url) == "http://datadog-emulator:8080/api/v2/series"
        assert json.loads(request.content)["series"][0]["points"][0]["value"] == 7
        return httpx.Response(202)

    async with httpx.AsyncClient(transport=httpx.MockTransport(transport)) as client:
        await publish_daily_gauges(
            client,
            DatadogSettings(local_emulator_enabled=True, api_key="disposable-test-key"),
            source,
            "discordia.usage.test",
            "owner",
            "development",
        )
    source.assert_awaited_once()
