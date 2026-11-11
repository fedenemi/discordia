"""Read minimal common communities from this owner's current memberships.

Both viewer and target predicates share the eligible SQL projection, including
cursor admission. No roster enumeration, role expansion or Users query occurs.
Each operation releases its read transaction before returning detached data;
SQL failure cannot be converted into an authoritative empty public result.
"""

from uuid import UUID

from sqlalchemy import and_, select, text, tuple_
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.modules.community.models import Membership, Server
from app.modules.community.mutual_servers import (
    MutualServer,
    MutualServerPage,
    MutualServersRequestError,
    MutualServersUnavailableError,
)


def eligible_page(viewer_id: UUID, target_id: UUID):
    """Use the same live-pair projection for both cursor admission and page rows.

    Current-only membership indexes support this intersection. Role grants are
    intentionally irrelevant, while suspended/deleted communities never qualify.
    Only minimal community columns and internal keyset positions are selected.
    """
    viewer = aliased(Membership, name="viewer_membership")
    target = aliased(Membership, name="target_membership")
    statement = (
        select(
            Server.id,
            Server.name,
            Server.icon_url,
            viewer.id.label("membership_id"),
            viewer.joined_at,
        )
        .join(viewer, viewer.server_id == Server.id)
        .join(target, and_(target.server_id == Server.id, target.user_id == target_id))
        .where(
            viewer.user_id == viewer_id, Server.suspended_at.is_(None), Server.deleted_at.is_(None)
        )
    )
    return statement, viewer


class SqlAlchemyMutualServersRepository:
    """Own one short read transaction and a local two-second SQL statement budget.

    Cursor and result predicates both require the current viewer/target pair and
    active community. Separate statements are not a cross-request lease. A removed
    viewer incarnation cannot anchor a later rejoin, and no external call or copied
    identity/projection occurs while this transaction owns a connection.
    """

    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def page(
        self, viewer: UUID, target: UUID, limit: int, cursor: UUID | None
    ) -> MutualServerPage:
        """Own one short read transaction with a local statement-time budget.

        The timeout bounds each SQL statement without changing pooled/global
        settings. Rollback releases failed reads, and dependency failure remains
        distinct from missing membership. No external I/O occurs under the lease.
        """
        if not 1 <= limit <= 50:
            raise MutualServersRequestError()
        try:
            async with self.session.begin():
                await self.session.execute(text("SET LOCAL statement_timeout = '2000ms'"))
                return await self.read(viewer, target, limit, cursor)
        except SQLAlchemyError as error:
            raise MutualServersUnavailableError() from error

    async def read(
        self, viewer_id: UUID, target_id: UUID, limit: int, cursor: UUID | None
    ) -> MutualServerPage:
        """Admit the cursor against this current pair before bounded keyset rows.

        A foreign/departed anchor is invalid, and a new membership cannot revive
        an old UUID. Both statements apply live predicates; the transaction is
        not a distributed or future membership lease. Lookahead exposes only a
        continuation position, never counts or private membership metadata.
        """
        statement, viewer = eligible_page(viewer_id, target_id)
        if cursor is not None:
            anchor = (
                await self.session.execute(statement.where(viewer.id == cursor))
            ).one_or_none()
            if anchor is None:
                raise MutualServersRequestError()
            statement = statement.where(
                tuple_(viewer.joined_at, viewer.id) < tuple_(anchor.joined_at, anchor.membership_id)
            )
        rows = (
            await self.session.execute(
                statement.order_by(viewer.joined_at.desc(), viewer.id.desc()).limit(limit + 1)
            )
        ).all()
        return MutualServerPage(
            tuple(MutualServer(row.id, row.name, row.icon_url) for row in rows[:limit]),
            rows[limit - 1].membership_id if len(rows) > limit else None,
        )
