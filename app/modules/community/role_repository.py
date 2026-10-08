"""Persist scoped role catalog, member pages, edits, assignments, and deletion.

The application service owns membership and grant policy. This adapter uses the
current scoped rows for reads and bounds role and explicit member pages.
Mutations use the active server row as a fence, then lock scoped child rows in
stable order. Role, assignment, server-version, and outbox state stays in the
caller-owned transaction. Default selection changes only the future-join
pointer; permission replacement and deletion keep grants, versions, and
invalidation intent together.
"""

from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import and_, func, or_, select
from sqlalchemy import delete as sql_delete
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
    membership and grants while holding this fence. Permission replacement also
    reads current grants, role revision, and assignment after any lock wait. This
    shared server-first order serializes the server-wide access version. The caller
    owns commit or rollback.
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
    await session.execute(sql_delete(RolePermission).where(RolePermission.role_id == role.id))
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


async def find_role(
    session: AsyncSession,
    server_id: UUID,
    role_id: UUID,
) -> Role | None:
    """Resolve a role only inside the requested server's scope.

    Catalog callers check membership before resolving a cursor, and role-member
    listing checks management authority before resolving its target. Mutation
    callers also check authority before resolving a target. The scoped query
    makes a foreign role indistinguishable from an absent role.
    """
    result = await session.execute(
        select(Role).where(Role.server_id == server_id, Role.id == role_id)
    )
    return result.scalar_one_or_none()


async def find_role_member_cursor(
    session: AsyncSession,
    server_id: UUID,
    role_id: UUID,
    cursor: UUID,
) -> UUID | None:
    """Accept only an assigned anchor from a current membership in this server.

    The scoped join makes departed, foreign, unassigned, and differently
    assigned UUIDs indistinguishable. The composite assignment index supports
    the lookup, and the service calls it only after actor and role checks.
    """
    result = await session.execute(
        select(MembershipRole.membership_id)
        .join(
            Membership,
            and_(
                Membership.id == MembershipRole.membership_id,
                Membership.server_id == MembershipRole.server_id,
            ),
        )
        .where(
            MembershipRole.server_id == server_id,
            MembershipRole.role_id == role_id,
            MembershipRole.membership_id == cursor,
            Membership.server_id == server_id,
        )
    )
    return result.scalar_one_or_none()


async def lock_role_for_deletion(
    session: AsyncSession,
    server_id: UUID,
    role_id: UUID,
) -> Role | None:
    """Lock and refresh only a target role inside its requested server.

    The caller holds the server mutation fence and has checked actor authority
    before resolving this target. Refreshing after the lock wait makes the
    optimistic revision and default comparison use committed role state. The
    row lock also prevents a new assignment or grant foreign key from attaching
    while explicit child cleanup proceeds; the caller retains transaction
    ownership.
    """
    result = await session.execute(
        select(Role)
        .where(Role.server_id == server_id, Role.id == role_id)
        .with_for_update()
        .execution_options(populate_existing=True)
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


async def delete_role(
    session: AsyncSession,
    server: Server,
    role: Role,
    actor_id: UUID,
) -> None:
    """Remove restricted role children and stage one permission-change intent.

    The service holds the active server fence and this role's scoped row lock.
    Set-based deletes remove assignments and explicit grants before the role so
    the RESTRICT foreign keys remain a final guard; other roles and members are
    untouched. One version increment and UTC event payload share the caller's
    transaction. The flush surfaces persistence failures before commit, while
    the request session retains rollback ownership. Large child sets therefore
    hold the server fence until PostgreSQL finishes the scoped deletes. The
    outbox stores intent only and does not assert broker publication.
    """
    server.access_version += 1
    await session.execute(
        sql_delete(MembershipRole).where(
            MembershipRole.server_id == server.id,
            MembershipRole.role_id == role.id,
        )
    )
    role_scope = select(Role.id).where(Role.server_id == server.id, Role.id == role.id)
    await session.execute(sql_delete(RolePermission).where(RolePermission.role_id.in_(role_scope)))
    await session.execute(sql_delete(Role).where(Role.server_id == server.id, Role.id == role.id))
    changed_at = datetime.now(UTC)
    session.add(
        CommunityOutbox(
            server_id=server.id,
            event_type="servers.permissions_changed.v1",
            access_version=server.access_version,
            payload={
                "server_id": str(server.id),
                "access_version": server.access_version,
                "actor_id": str(actor_id),
                "changed_at": changed_at.isoformat().replace("+00:00", "Z"),
            },
        )
    )
    await session.flush()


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


async def read_role_member_page(
    session: AsyncSession,
    server_id: UUID,
    role_id: UUID,
    limit: int,
    cursor: UUID | None,
) -> list[tuple[UUID, UUID]]:
    """Read one bounded page of explicit assignments as membership/user IDs.

    The existing ``(server_id, role_id, membership_id)`` index supports the
    scope, UUID order, and forward cursor. Joining current memberships excludes
    stale incarnations, while selecting only the two public references avoids
    assignment audit and profile data. A ``limit + 1`` sentinel reveals another
    page without a count; each request remains an independent current read.
    """
    statement = (
        select(MembershipRole.membership_id, Membership.user_id)
        .join(
            Membership,
            and_(
                Membership.id == MembershipRole.membership_id,
                Membership.server_id == MembershipRole.server_id,
            ),
        )
        .where(
            MembershipRole.server_id == server_id,
            MembershipRole.role_id == role_id,
            Membership.server_id == server_id,
        )
    )
    if cursor is not None:
        statement = statement.where(MembershipRole.membership_id > cursor)
    result = await session.execute(
        statement.order_by(MembershipRole.membership_id).limit(limit + 1)
    )
    return [(membership_id, user_id) for membership_id, user_id in result.all()]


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

    The caller holds server, membership, role and existing pair locks; the server
    fence serializes absence. After rejecting no-ops, pair, access version and
    intent flush in one transaction. The caller commits; rollback before commit
    leaves all three unchanged. A configured worker may later attempt publication.
    Flush, commit and HTTP success do not guarantee broker confirmation,
    downstream refresh or eviction.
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
