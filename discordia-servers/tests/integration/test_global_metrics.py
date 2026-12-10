"""Verify UTC creation windows include retained suspended and terminal roots."""

from datetime import UTC, date, datetime
from uuid import uuid4

import pytest
from sqlalchemy import update
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.core.metrics import MetricPeriod
from app.modules.community.metrics import ServerMetricRepository
from app.modules.community.models import Server
from tests.integration.test_community_schema import _create_community

pytestmark = pytest.mark.integration


async def test_global_creation_uses_utc_bounds_and_retains_later_state(database_connection):
    active = await _create_community(database_connection, name="Active metrics fixture")
    suspended = await _create_community(database_connection, name="Suspended metrics fixture")
    deleted = await _create_community(database_connection, name="Deleted metrics fixture")
    outside = await _create_community(database_connection, name="Outside metrics fixture")
    for target, at in [
        (active, datetime(2025, 3, 1, tzinfo=UTC)),
        (suspended, datetime(2025, 3, 1, 23, 59, 59, tzinfo=UTC)),
        (deleted, datetime(2025, 3, 2, tzinfo=UTC)),
        (outside, datetime(2025, 3, 3, tzinfo=UTC)),
    ]:
        await database_connection.execute(
            update(Server).where(Server.id == target.server_id).values(created_at=at)
        )
    await database_connection.execute(
        update(Server)
        .where(Server.id == suspended.server_id)
        .values(suspended_at=datetime.now(UTC), suspended_by_user_id=uuid4())
    )
    await database_connection.execute(
        update(Server)
        .where(Server.id == deleted.server_id)
        .values(
            deleted_at=datetime.now(UTC),
            deleted_by_user_id=uuid4(),
            owner_membership_id=None,
            default_role_id=None,
        )
    )
    factory = async_sessionmaker(
        database_connection, expire_on_commit=False, join_transaction_mode="create_savepoint"
    )
    reader = ServerMetricRepository(factory)
    first = MetricPeriod(date(2025, 3, 1), date(2025, 3, 1), datetime.now(UTC))
    assert await reader.read_count(first) == (2, None)
    assert await reader.read_count(
        MetricPeriod(date(2025, 3, 1), date(2025, 3, 2), datetime.now(UTC))
    ) == (3, None)
    assert await reader.daily_counts(date(2025, 3, 1), date(2025, 3, 4)) == {
        date(2025, 3, 1): 2,
        date(2025, 3, 2): 1,
        date(2025, 3, 3): 1,
        date(2025, 3, 4): 0,
    }
