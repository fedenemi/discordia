"""Persist server-scoped role creation and bounded role-catalog pages.

The application service owns membership and grant policy. This adapter uses
the existing SQLAlchemy models and the active server row as a mutation fence;
the service keeps the resulting role and grant rows in one transaction.
"""

from uuid import UUID

from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.community.models import Role, RolePermission, Server


async def lock_server(session: AsyncSession, server_id: UUID) -> Server | None:
    """Lock an active server before any role mutation or authorization recheck.

    Role creation allocates a position from the server's current tail and must
    observe membership and grants after any lock wait. Sharing the server-first
    order with membership, default-assignment, and suspension workflows prevents
    stale authorization and tail collisions. The caller owns commit or rollback.
    """
    result = await session.execute(
        select(Server)
        .where(Server.id == server_id, Server.suspended_at.is_(None))
        .with_for_update()
    )
    return result.scalar_one_or_none()


async def insert_role(
    session: AsyncSession,
    server: Server,
    name: str,
    permissions: list[str],
) -> Role:
    """Append one role and flush its grants without taking transaction ownership.

    The caller must already hold the active server row lock. Reading the tail
    only after that fence serializes concurrent appends; flushing the role first
    satisfies its foreign key before all grant rows are flushed in the same
    transaction. A later failure therefore rolls back both parts together.
    """
    maximum = await session.scalar(
        select(func.max(Role.hierarchy_position)).where(Role.server_id == server.id)
    )
    position = 0 if maximum is None else maximum + 1
    role = Role(
        server_id=server.id,
        name=name,
        hierarchy_position=position,
        version=1,
    )
    session.add(role)
    await session.flush([role])
    session.add_all(
        RolePermission(role_id=role.id, permission=permission) for permission in permissions
    )
    await session.flush()
    return role


async def find_role_cursor(
    session: AsyncSession,
    server_id: UUID,
    cursor: UUID,
) -> Role | None:
    """Resolve a page position only after membership has passed in the service.

    The server predicate makes a foreign UUID indistinguishable from an absent
    or removed anchor, so the service can return one safe restart error.
    """
    result = await session.execute(
        select(Role).where(Role.server_id == server_id, Role.id == cursor)
    )
    return result.scalar_one_or_none()


async def read_role_page(
    session: AsyncSession,
    server_id: UUID,
    limit: int,
    anchor: Role | None,
) -> tuple[list[Role], dict[UUID, list[str]], bool]:
    """Read at most one role page, then bulk-load grants for only returned roles.

    Position and UUID define deterministic forward order; separate requests see
    current state rather than a frozen snapshot. Limiting parent rows first keeps
    grant counts from consuming the role limit and bounds grant loading to 100 roles.
    """
    statement = select(Role).where(Role.server_id == server_id)
    if anchor is not None:
        statement = statement.where(
            or_(
                Role.hierarchy_position > anchor.hierarchy_position,
                and_(
                    Role.hierarchy_position == anchor.hierarchy_position,
                    Role.id > anchor.id,
                ),
            )
        )
    selected = list(
        (
            await session.execute(
                statement.order_by(Role.hierarchy_position, Role.id).limit(limit + 1)
            )
        )
        .scalars()
        .all()
    )
    has_more = len(selected) > limit
    roles = selected[:limit]
    role_ids = [role.id for role in roles]
    grants: dict[UUID, list[str]] = {role_id: [] for role_id in role_ids}
    if role_ids:
        rows = await session.execute(
            select(RolePermission.role_id, RolePermission.permission)
            .where(RolePermission.role_id.in_(role_ids))
            .order_by(RolePermission.role_id, RolePermission.permission)
        )
        for role_id, permission in rows:
            grants[role_id].append(permission)
    return roles, grants, has_more
