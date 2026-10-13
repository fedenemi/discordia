"""Read administrative pages and current membership counts from Servers PostgreSQL.

The caller owns the operation-scoped session. These queries never consult Users,
write data, or authorize an actor; the application service must authorize first.
"""

from uuid import UUID

from sqlalchemy import func, select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.community.administration import ServerListPosition
from app.modules.community.models import Membership, Server
from app.modules.community.schemas import AdminServerSummary


class SqlAlchemyAdministrativeServerRepository:
    """Use existing creation, name-prefix and membership indexes for bounded reads.

    Membership rows represent current membership incarnations, including owners.
    Counting those rows avoids role/channel multiplication and does not infer user
    account status from another service. No application-side count cache is used.
    """

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def find_cursor(self, cursor: UUID, q: str) -> ServerListPosition | None:
        """Resolve a still-existing anchor with the same literal prefix filter.

        Removing or renaming the anchor can invalidate continuation. The lookup
        neither locks the server nor reserves a snapshot for subsequent page reads.
        """

        statement = select(Server.id, Server.created_at).where(
            Server.id == cursor, Server.deleted_at.is_(None)
        )
        if q:
            statement = statement.where(_name_prefix(q))
        row = (await self._session.execute(statement)).one_or_none()
        return ServerListPosition(id=row.id, created_at=row.created_at) if row else None

    async def list_servers(
        self, limit: int, q: str, position: ServerListPosition | None
    ) -> list[AdminServerSummary]:
        """Select the page before joining memberships, then count in one statement.

        The lookahead row determines continuation without an unbounded total count.
        Grouping only the selected servers keeps counts in the same PostgreSQL
        statement snapshot as their metadata, including committed joins and leaves.
        Descending UUID breaks ties in creation time; separate pages remain live.
        """

        page = select(Server.id, Server.name, Server.created_at, Server.suspended_at).where(
            Server.deleted_at.is_(None)
        )
        if q:
            page = page.where(_name_prefix(q))
        if position is not None:
            page = page.where(
                tuple_(Server.created_at, Server.id) < tuple_(position.created_at, position.id)
            )
        selected = (
            page.order_by(Server.created_at.desc(), Server.id.desc()).limit(limit + 1).subquery()
        )
        statement = (
            select(
                selected.c.id,
                selected.c.name,
                selected.c.created_at,
                selected.c.suspended_at,
                func.count(Membership.id).label("member_count"),
            )
            .outerjoin(Membership, Membership.server_id == selected.c.id)
            .group_by(
                selected.c.id,
                selected.c.name,
                selected.c.created_at,
                selected.c.suspended_at,
            )
            .order_by(selected.c.created_at.desc(), selected.c.id.desc())
        )
        rows = (await self._session.execute(statement)).mappings().all()
        return [AdminServerSummary.model_validate(row) for row in rows]


def _name_prefix(q: str):
    """Treat wildcard and escape characters literally, matching the lowercase index.

    PostgreSQL lowercases both operands with its database collation: Python's
    Unicode casing can produce a different prefix, such as a combining dot for
    capital dotted I. Escape the user's backslashes before '%' and '_' so those
    characters remain literal; only the appended wildcard broadens the prefix.
    """

    pattern = q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
    return func.lower(Server.name).like(func.lower(pattern), escape="\\")
