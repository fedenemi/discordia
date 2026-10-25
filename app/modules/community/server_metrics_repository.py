"""Persist first-join facts and bounded server/day projections in PostgreSQL.

Membership writers stage immutable history within their existing transaction;
the application owns authorization and snapshot lifetime for metric reads.
"""

from datetime import UTC, date, datetime, timedelta
from uuid import UUID

from sqlalchemy import Date, cast, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.metrics import MetricPeriod, MetricsUnavailable
from app.modules.community.models import (
    Membership,
    Server,
    ServerFirstJoin,
    ServerMembershipDay,
    ServerMetricsState,
)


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


async def stage_membership_count(
    session: AsyncSession, server_id: UUID, *, created_at: datetime | None = None
) -> None:
    """Capture actual membership after a successful transition under the server lock.

    Bootstrap owns a new root; join, departure and ban callers hold the common
    root fence. Flush and count current rows through the server membership index,
    including the owner, rather than deriving totals from first joins or events.
    Bootstrap records the initial owner count on the root's UTC creation date,
    even when bootstrap finishes after midnight. Later transitions sample the
    database clock after acquiring the fence, so a waiting join uses the new day.
    Carry-forward then covers unchanged dates. A failed transaction rolls back
    its snapshot, membership and publication intent together; replay paths do not
    call this function. No network or broker participates in counting.
    """
    await session.flush()
    observed_at, member_count = (
        await session.execute(
            select(func.clock_timestamp(), func.count())
            .select_from(Membership)
            .where(Membership.server_id == server_id)
        )
    ).one()
    statement = insert(ServerMembershipDay).values(
        server_id=server_id,
        day=(created_at or observed_at).astimezone(UTC).date(),
        member_count=member_count,
    )
    await session.execute(
        statement.on_conflict_do_update(
            index_elements=[ServerMembershipDay.server_id, ServerMembershipDay.day],
            set_={"member_count": statement.excluded.member_count},
        )
    )


async def read_membership_days(
    session: AsyncSession, server_id: UUID, period: MetricPeriod
) -> tuple[datetime, dict[date, int]]:
    """Read a bounded daily series in the caller's authorized repeatable snapshot.

    The compound primary key supplies one preceding snapshot plus at most ninety
    changed dates. Carry forward counts without scanning all retained history.
    New servers begin at creation; neither rollout nor creation invents earlier
    membership. A missing baseline after coverage is a storage failure, not zero.
    """
    cutover = await session.scalar(select(ServerMetricsState.membership_started_at))
    created_at = await session.scalar(select(Server.created_at).where(Server.id == server_id))
    if cutover is None or created_at is None:
        raise MetricsUnavailable
    coverage = max(cutover, created_at)
    previous = await session.scalar(
        select(ServerMembershipDay.member_count)
        .where(
            ServerMembershipDay.server_id == server_id, ServerMembershipDay.day < period.start_date
        )
        .order_by(ServerMembershipDay.day.desc())
        .limit(1)
    )
    rows = await session.execute(
        select(ServerMembershipDay.day, ServerMembershipDay.member_count)
        .where(
            ServerMembershipDay.server_id == server_id,
            ServerMembershipDay.day.between(period.start_date, period.end_date),
        )
        .order_by(ServerMembershipDay.day)
    )
    changes, counts = dict(rows.all()), {}
    for offset in range((period.end_date - period.start_date).days + 1):
        day = period.start_date + timedelta(days=offset)
        previous = changes.get(day, previous)
        if day >= coverage.date():
            if previous is None:
                raise MetricsUnavailable
            counts[day] = previous
    return coverage, counts
