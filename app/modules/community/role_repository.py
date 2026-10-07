"""Persist role creation, catalogs, default selection, and assignments.

The application service owns membership and grant policy. This adapter uses
the active server row as the mutation fence, then locks scoped child rows in
stable order. Role and assignment state stays in the caller-owned transaction;
assignment changes share that transaction with the access counter and pending
event intent, while default selection changes only the server's default pointer.
"""

from uuid import UUID

from sqlalchemy import and_, func, or_, select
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
    """Lock and refresh the active server before role policy reads or writes.

    The server row serializes cooperating role mutations with invitation joins
    and suspension. Refreshing an already-loaded identity-map row matters after
    a wait: default selection must compare against the committed pointer, and
    role creation must allocate from the current tail. Services recheck current
    membership and grants while holding this fence. The caller owns commit or
    rollback.
    """
    result = await session.execute(
        select(Server)
        .where(Server.id == server_id, Server.suspended_at.is_(None))
        .with_for_update()
        .execution_options(populate_existing=True)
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


async def find_role(
    session: AsyncSession,
    server_id: UUID,
    role_id: UUID,
) -> Role | None:
    """Resolve a role only inside the requested server's scope.

    Catalog callers check membership before looking up a cursor; mutation
    callers also check authority before resolving a target. The scoped query
    makes a foreign role indistinguishable from an absent role.
    """
    result = await session.execute(
        select(Role).where(Role.server_id == server_id, Role.id == role_id)
    )
    return result.scalar_one_or_none()


async def read_role_permissions(session: AsyncSession, role_id: UUID) -> list[str]:
    """Read only a role's explicit grants after its scoped target lookup.

    The service uses this current set for the limited-manager delegation
    ceiling and for the shared role response; it is not an effective access
    decision and does not expand administrator into other permission names.
    """
    result = await session.scalars(
        select(RolePermission.permission)
        .where(RolePermission.role_id == role_id)
        .order_by(RolePermission.permission)
    )
    return list(result)


async def set_default_role(session: AsyncSession, server: Server, role_id: UUID) -> None:
    """Flush only the selected default pointer inside the caller's transaction.

    The service must already hold the server fence and have checked current
    membership, authority, the grant ceiling, and a same-server target. Keeping
    this write to the pointer preserves existing assignments and leaves role
    versions, access_version, and outbox state outside this future-join policy.
    Commit or rollback remains the operation-scoped session's responsibility.
    """
    server.default_role_id = role_id
    await session.flush([server])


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


async def lock_assignment_memberships(
    session: AsyncSession,
    server_id: UUID,
    actor_user_id: UUID,
    target_membership_id: UUID,
) -> tuple[Membership | None, Membership | None]:
    """Lock current actor and scoped target memberships in stable UUID order.

    The service calls this only after the server fence and role-management
    check. Filtering both references by ``server_id`` prevents a foreign
    membership ID from being resolved, while locking both rows in ID order
    cooperates with other server-first child mutations.
    """
    statement = (
        select(Membership)
        .where(
            Membership.server_id == server_id,
            or_(
                Membership.user_id == actor_user_id,
                Membership.id == target_membership_id,
            ),
        )
        .order_by(Membership.id)
        .with_for_update()
    )
    rows = list((await session.execute(statement)).scalars().all())
    actor = next((row for row in rows if row.user_id == actor_user_id), None)
    target = next((row for row in rows if row.id == target_membership_id), None)
    return actor, target


async def lock_role(session: AsyncSession, server_id: UUID, role_id: UUID) -> Role | None:
    """Lock a role only inside the authorized server's existing mutation fence.

    Role rows and their grant children are resolved after membership policy.
    The server predicate makes an absent or foreign role indistinguishable to
    the application service, and the caller rechecks authority after this lock.
    """
    result = await session.execute(
        select(Role).where(Role.server_id == server_id, Role.id == role_id).with_for_update()
    )
    return result.scalar_one_or_none()


async def lock_assignment(
    session: AsyncSession,
    server_id: UUID,
    membership_id: UUID,
    role_id: UUID,
) -> MembershipRole | None:
    """Lock the exact scoped assignment after actor, member, and role checks.

    The server fence also serializes the absent-pair case, where PostgreSQL has
    no row to lock. This lookup therefore supports checked idempotent retries
    without a duplicate insert or an assignment-state race.
    """
    result = await session.execute(
        select(MembershipRole)
        .where(
            MembershipRole.server_id == server_id,
            MembershipRole.membership_id == membership_id,
            MembershipRole.role_id == role_id,
        )
        .with_for_update()
    )
    return result.scalar_one_or_none()


async def persist_assignment_change(
    session: AsyncSession,
    server: Server,
    membership_id: UUID,
    role_id: UUID,
    actor_user_id: UUID,
    assigned: bool,
    assignment: MembershipRole | None,
    changed_at: str,
) -> None:
    """Write one real pair transition with its counter and pending event intent.

    The caller holds server, membership, role, and any existing pair locks; the
    server fence serializes absence. After no-ops are rejected, the assignment
    pair, access version, and event intent flush in one transaction; the caller
    commits it, so rollback before commit leaves all three unchanged. A
    separately configured worker may later attempt publication, but flush,
    commit, or HTTP success does not promise broker confirmation, downstream
    refresh, or eviction.
    """
    if assigned:
        if assignment is not None:
            raise ValueError("A persisted grant must change an absent assignment")
        session.add(
            MembershipRole(
                server_id=server.id,
                membership_id=membership_id,
                role_id=role_id,
                assigned_by_user_id=actor_user_id,
            )
        )
    else:
        if assignment is None:
            raise ValueError("A persisted removal must change an existing assignment")
        await session.delete(assignment)

    server.access_version += 1
    session.add(
        CommunityOutbox(
            server_id=server.id,
            event_type="servers.permissions_changed.v1",
            access_version=server.access_version,
            payload={
                "server_id": str(server.id),
                "access_version": server.access_version,
                "actor_id": str(actor_user_id),
                "changed_at": changed_at,
            },
        )
    )
    await session.flush()
