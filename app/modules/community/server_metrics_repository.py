"""Persist first-join facts and bounded server/day projections in PostgreSQL.

Membership writers stage immutable history within their existing transaction;
the application owns authorization and snapshot lifetime for metric reads.
"""

from datetime import date, datetime
from uuid import UUID

from sqlalchemy import Date, cast, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.metrics import MetricPeriod, MetricsUnavailable
from app.modules.community.models import ServerFirstJoin, ServerMetricsState


async def stage_first_join(
    session: AsyncSession, server_id: UUID, user_id: UUID, joined_at: datetime
) -> None:
    """Stage an immutable first join beside the authoritative membership write.

    The caller owns commit and the existing server fence. The unique pair also
    protects concurrent inserts. Neither a rejoin nor a request replay rewrites
    the original date; a failed membership transaction rolls this fact back too.
    """
    await session.execute(
        insert(ServerFirstJoin)
        .values(server_id=server_id, user_id=user_id, joined_at=joined_at)
        .on_conflict_do_nothing()
    )


async def read_join_days(
    session: AsyncSession, server_id: UUID, period: MetricPeriod
) -> tuple[datetime, dict[date, int]]:
    """Return only tracked join dates from the caller's authorized read snapshot.

    The indexed server/time range never joins current membership: departure cannot
    erase past first joins. Legacy seed rows before cutover suppress rejoins but
    never manufacture historical totals. Missing cutover state is unavailable.
    """
    coverage = await session.scalar(select(ServerMetricsState.started_at))
    if coverage is None:
        raise MetricsUnavailable
    day = cast(func.timezone("UTC", ServerFirstJoin.joined_at), Date)
    rows = await session.execute(
        select(day, func.count())
        .where(
            ServerFirstJoin.server_id == server_id,
            ServerFirstJoin.joined_at >= max(period.starts_at, coverage),
            ServerFirstJoin.joined_at < period.ends_at,
        )
        .group_by(day)
    )
    return coverage, dict(rows.all())
