"""Persist role creation, permission replacement, and bounded server catalogs.

The application service owns membership and grant policy. This adapter uses
the existing SQLAlchemy models and the active server row as a mutation fence;
the service keeps role grants, versions, and invalidation intent in one transaction.
"""

from datetime import datetime
from uuid import UUID

from sqlalchemy import and_, delete, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.community.models import (
    CommunityOutbox,
    Membership,
    MembershipRole,
    Role,
    RolePermission,
    Server,
)


async def lock_server(session: AsyncSession, server_id: UUID) -> Server | None:
    """Lock an active server before any role mutation or authorization recheck.

    Creation reads the current role tail; permission replacement reads current
    membership, grants, role revision, and assignment after any lock wait. Sharing
    the server-first order with access-changing workflows prevents stale authority
    and serializes the server-wide access version. The caller owns commit or rollback.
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


async def find_role_for_update(
    session: AsyncSession,
    server_id: UUID,
    role_id: UUID,
) -> Role | None:
    """Lock only the requested role inside its server after the server fence.

    Filtering by both IDs keeps a foreign role indistinguishable from an absent
    one. The row lock protects the version and grant replacement through commit;
    the preceding server lock provides one ordering point for all access edits.
    """
    result = await session.execute(
        select(Role).where(Role.server_id == server_id, Role.id == role_id).with_for_update()
    )
    return result.scalar_one_or_none()


async def read_role_permissions(session: AsyncSession, role_id: UUID) -> set[str]:
    """Read the target's explicit grants while its server mutation fence is held.

    The service needs the old set for a manager's grant ceiling and no-op test;
    absent rows grant nothing, so this query does not infer defaults or overrides.
    """
    result = await session.execute(
        select(RolePermission.permission)
        .where(RolePermission.role_id == role_id)
        .order_by(RolePermission.permission)
    )
    return set(result.scalars().all())


async def is_role_assigned_to_member(
    session: AsyncSession,
    server_id: UUID,
    user_id: UUID,
    role_id: UUID,
) -> bool:
    """Check the actor's current membership incarnation for the target assignment.

    Joining through Membership prevents a prior departure's stable user identity
    from triggering the own-administrator guard after a rejoin. The active server
    lock keeps this assignment check ordered with supported assignment mutations.
    """
    result = await session.execute(
        select(MembershipRole.membership_id)
        .join(Membership, Membership.id == MembershipRole.membership_id)
        .where(
            Membership.server_id == server_id,
            Membership.user_id == user_id,
            MembershipRole.server_id == server_id,
            MembershipRole.role_id == role_id,
        )
        .limit(1)
    )
    return result.scalar_one_or_none() is not None


async def replace_role_permissions_and_record_event(
    session: AsyncSession,
    *,
    server: Server,
    role: Role,
    actor_user_id: UUID,
    permissions: list[str],
    changed_at: datetime,
) -> None:
    """Replace grants and persist both fences plus one role invalidation intent.

    The caller holds the active server and target role locks and has already
    validated authority and the supplied revision. No member fan-out is needed:
    existing access queries read these grant rows directly. A real edit changes the
    role timestamp and both versions once. The event payload is exactly
    ``server_id``, ``access_version``, ``actor_id``, and aware ``changed_at``. The
    outbox row shares the transaction with the replacement, so a failed flush or commit
    rolls everything back. The existing publisher may delay or repeat the
    committed intent; this is not a socket-eviction or consumer-completion guarantee.
    """
    await session.execute(delete(RolePermission).where(RolePermission.role_id == role.id))
    role.version += 1
    role.updated_at = changed_at
    server.access_version += 1
    session.add_all(
        RolePermission(role_id=role.id, permission=permission) for permission in permissions
    )
    session.add(
        CommunityOutbox(
            server_id=server.id,
            event_type="servers.permissions_changed.v1",
            access_version=server.access_version,
            payload={
                "server_id": str(server.id),
                "access_version": server.access_version,
                "actor_id": str(actor_user_id),
                "changed_at": changed_at.isoformat(),
            },
        )
    )
    await session.flush()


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
