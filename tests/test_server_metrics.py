"""Protect owner authorization, unknown history and distinct-period semantics."""

from datetime import UTC, date, datetime
from unittest.mock import AsyncMock
from uuid import uuid4

import httpx
import pytest
from pymongo.errors import PyMongoError

from app.core.config import ServersSettings
from app.core.factory import create_app
from app.core.metrics import MetricPeriod
from app.integrations.channel_access import (
    ChannelAccessUnavailable,
    HttpServersChannelAccessVerifier,
)
from app.modules.messages.server_metrics import (
    ServerMetricRepository,
    ServerMetricsResponse,
    indicator,
)
from app.modules.messages.server_metrics_service import (
    ServerMetricDenied,
    read_server_metrics,
    read_staff_server_metrics,
    record_server_activity,
)


def test_unknown_overlap_and_daily_uniques_do_not_become_period_totals():
    coverage = datetime(2026, 1, 2, 12, tzinfo=UTC)
    period = MetricPeriod(date(2026, 1, 1), date(2026, 1, 3), datetime(2026, 1, 4, tzinfo=UTC))
    result = indicator(period, coverage, {date(2026, 1, 2): 2, date(2026, 1, 3): 2}, 3)
    assert result.count == 3
    assert not result.complete
    assert [row.count for row in result.daily] == [None, 2, 2]
    assert [row.complete for row in result.daily] == [False, False, True]


@pytest.mark.parametrize("status", [403, 404])
async def test_denied_authority_precedes_all_metric_reads(status):
    repository, verifier = AsyncMock(), AsyncMock()
    verifier.server_metrics_access.return_value = status
    with pytest.raises(ServerMetricDenied) as caught:
        await read_server_metrics(repository, verifier, uuid4(), uuid4(), None, None)
    assert caught.value.status == status
    repository.read.assert_not_called()


async def test_foreground_observation_cannot_write_without_current_membership():
    repository, verifier = AsyncMock(), AsyncMock()
    verifier.get_navigation_membership.return_value = None
    with pytest.raises(ServerMetricDenied):
        await record_server_activity(repository, verifier, uuid4(), uuid4())
    repository.record_activity.assert_not_called()


@pytest.mark.parametrize(
    "payload", [{"allowed": True, "server_id": "other"}, {"allowed": False}, {"allowed": "true"}]
)
async def test_malformed_or_foreign_admin_grants_fail_closed(payload):
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda request: httpx.Response(200, json=payload))
    ) as client:
        verifier = HttpServersChannelAccessVerifier(
            ServersSettings(base_url="http://servers.test", service_credential="test-only"),
            client=client,
        )
        with pytest.raises(ChannelAccessUnavailable):
            await verifier.server_metrics_access(uuid4(), uuid4())


async def test_staff_server_read_requires_global_staff_before_any_read():
    repository = AsyncMock()
    with pytest.raises(ServerMetricDenied) as caught:
        await read_staff_server_metrics(repository, False, uuid4(), None, None)
    assert caught.value.status == 403
    repository.read.assert_not_called()


async def test_staff_server_read_resolves_period_without_a_servers_decision():
    repository = AsyncMock()
    server_id = uuid4()
    await read_staff_server_metrics(repository, True, server_id, date(2026, 1, 1), date(2026, 1, 3))
    called_server, period = repository.read.await_args.args
    assert called_server == server_id
    assert (period.start_date, period.end_date) == (date(2026, 1, 1), date(2026, 1, 3))


def staff_metrics_response(server_id):
    period = MetricPeriod(date(2026, 1, 1), date(2026, 1, 1), datetime(2026, 1, 2, tzinfo=UTC))
    coverage = datetime(2025, 12, 1, tzinfo=UTC)
    return ServerMetricsResponse(
        server_id=server_id,
        start_date=period.start_date,
        end_date=period.end_date,
        as_of=period.as_of,
        active_members=indicator(period, coverage, {date(2026, 1, 1): 2}, 2),
        messages_sent=indicator(period, coverage, {date(2026, 1, 1): 5}, 5),
    )


@pytest.mark.parametrize(
    "staff,expected", [("true", 200), ("false", 403), ("TRUE", 401), (None, 401)]
)
async def test_staff_server_metrics_http_contract(settings, monkeypatch, staff, expected):
    app = create_app(settings)
    app.state.mongo_database = app.state.mongo_client = None
    server_id = uuid4()
    read = AsyncMock(return_value=staff_metrics_response(server_id))
    monkeypatch.setattr(ServerMetricRepository, "read", read)
    access = AsyncMock()
    monkeypatch.setattr(HttpServersChannelAccessVerifier, "server_metrics_access", access)
    headers = {"X-Discordia-User-Id": "00000000-0000-4000-8000-000000000001"}
    if staff is not None:
        headers["X-Discordia-Is-Staff"] = staff
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get(
            f"/api/v1/messages/admin/servers/{server_id}/metrics", headers=headers
        )
    assert response.status_code == expected
    assert response.headers["Cache-Control"] == "no-store"
    access.assert_not_awaited()
    if expected == 200:
        assert response.json()["messages_sent"]["count"] == 5
        assert response.json()["server_id"] == str(server_id)
    else:
        read.assert_not_awaited()


async def test_staff_server_metrics_hide_provider_failures(settings, monkeypatch):
    app = create_app(settings)
    app.state.mongo_database = app.state.mongo_client = None
    monkeypatch.setattr(ServerMetricRepository, "read", AsyncMock(side_effect=PyMongoError("x")))
    headers = {
        "X-Discordia-User-Id": "00000000-0000-4000-8000-000000000001",
        "X-Discordia-Is-Staff": "true",
    }
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        unavailable = await client.get(
            f"/api/v1/messages/admin/servers/{uuid4()}/metrics", headers=headers
        )
        invalid = await client.get(
            f"/api/v1/messages/admin/servers/{uuid4()}/metrics",
            headers=headers,
            params={"start_date": "2026-01-02", "end_date": "2026-01-01"},
        )
    assert (unavailable.status_code, unavailable.json()) == (503, {"detail": "Metrics unavailable"})
    assert invalid.status_code == 422
