"""Protect owner authorization, unknown history and distinct-period semantics."""

from datetime import UTC, date, datetime
from unittest.mock import AsyncMock
from uuid import uuid4

import httpx
import pytest

from app.core.config import ServersSettings
from app.core.metrics import MetricPeriod
from app.integrations.channel_access import (
    ChannelAccessUnavailable,
    HttpServersChannelAccessVerifier,
)
from app.modules.messages.server_metrics import indicator
from app.modules.messages.server_metrics_service import (
    ServerMetricDenied,
    read_server_metrics,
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
