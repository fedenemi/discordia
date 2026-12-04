"""Apply current Servers policy for role changes and scoped reads.

Routers delegate transport validation here, and persistence stays in
role_repository. Mutations take the active server fence before rechecking
current authority and resolving targets; catalog and privileged member reads
check current membership and authority before looking up scoped role data.
Default selection changes future-join policy, while assignment, permission
replacement, and deletion commit their access-version and invalidation intent
with the corresponding role state.
"""

from datetime import UTC, datetime
from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.action_log import log_action
from app.modules.community import channel_permission_repository, repository, role_repository
from app.modules.community.live_events import SERVER_MEMBERS, record_live_event
from app.modules.community.models import Membership, MembershipRole, Role, Server
from app.modules.community.schemas import (
    CreateRoleRequest,
    DeleteRoleRequest,
    MemberRoleResponse,
    ReorderRoleRequest,
    ReorderRoleResponse,
    ReplaceRolePermissionsRequest,
    RoleListResponse,
    RoleMemberListResponse,
    RoleMemberResponse,
    RoleResponse,
    SelectDefaultRoleRequest,
)

_INITIAL_ROLE_PERMISSIONS = frozenset(repository._DEFAULT_ROLE_PERMISSIONS)


async def _require_active_member(
    session: AsyncSession,
    user_id: UUID,
    server_id: UUID,
) -> Server:
    """Hide absent, suspended, and non-member servers behind the same 404.

    Call this before resolving a cursor or target role, so catalog and mutation
    requests cannot discover an inaccessible community or role ID.
    """
    server = await repository.find_server_for_member(session, user_id, server_id)
    if server is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Server not found")
    return server


def _may_create_role(is_owner: bool, permissions: set[str]) -> bool:
    """Apply owner/admin bypass or the complete fixed-grant ceiling for managers.

    A role name, display position, or platform staff state is not authority. A
    limited manager must already hold every grant placed on a newly created role.
    """
    return (
        is_owner
        or "administrator" in permissions
        or ("manage_roles" in permissions and permissions >= _INITIAL_ROLE_PERMISSIONS)
    )


def _may_manage_roles(is_owner: bool, permissions: set[str]) -> bool:
    """Require current ownership, administrator, or the explicit management grant.

    Names, hierarchy position, creator identity, and global staff status are
    not community authority. The caller first proves active-server membership.
    """
    return is_owner or "administrator" in permissions or "manage_roles" in permissions


def _check_assignment_grant_ceiling(
    is_owner: bool,
    actor_permissions: set[str],
    role_permissions: set[str],
) -> None:
    """Keep limited managers from delegating grants outside their current union.

    Owners and explicit administrators bypass this ceiling. An empty role is
    safe for a manager, while a role containing even one extra grant is denied.
    """
    if (
        not is_owner
        and "administrator" not in actor_permissions
        and not role_permissions.issubset(actor_permissions)
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Missing required permission",
        )


async def _require_role_manager(
    session: AsyncSession,
    user_id: UUID,
    server_id: UUID,
) -> tuple[bool, set[str]]:
    """Re-read the current actor and grants after each potentially blocking lock.

    The active membership check hides inaccessible servers before role data is
    resolved. ``get_effective_permissions`` unions explicit grants on that
    membership incarnation; this helper does not trust client hints or staff
    state and does not turn ``manage_roles`` into unrestricted delegation.
    """
    await _require_active_member(session, user_id, server_id)
    is_owner, permissions = await repository.get_effective_permissions(session, server_id, user_id)
    if not _may_manage_roles(is_owner, permissions):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Missing required permission",
        )
    return is_owner, permissions


def _require_role_edit_authority(is_owner: bool, permissions: set[str]) -> None:
    """Require current owner, administrator, or manage_roles authority.

    The caller checks membership after acquiring the active server lock, so this
    decision uses the actor's current role union. Names, display hierarchy, and
    global staff identity do not grant role-edit authority.
    """
    if is_owner or "administrator" in permissions or "manage_roles" in permissions:
        return
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail="Missing required permission",
    )


def _require_role_grant_ceiling(
    is_owner: bool,
    actor_permissions: set[str],
    current_permissions: set[str],
    desired_permissions: set[str],
) -> None:
    """Keep limited managers inside their current explicit grant union.

    Owners and administrators can edit any grant set. A manage_roles-only actor
    must already hold both every current target grant and every requested grant;
    checking both prevents a manager from laundering authority out of a role they
    could not otherwise administer or adding a new capability to another member.
    """
    if is_owner or "administrator" in actor_permissions:
        return
    if not current_permissions <= actor_permissions or not desired_permissions <= actor_permissions:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Missing required permission",
        )


async def _require_role_channel_ceiling(
    session: AsyncSession,
    user_id: UUID,
    server_id: UUID,
    role_id: UUID,
    is_owner: bool,
    permissions: set[str],
) -> None:
    """Keep existing role operations from bypassing channel-rule delegation limits.

    Checking only a role's ordinary grants would let a limited manager assign a
    powerful channel allow or remove an inaccessible deny. The same current SQL
    predicate used for channel access checks every named override permission.
    Owners and explicit administrators retain their established bypass.
    """
    if is_owner or "administrator" in permissions:
        return
    if await channel_permission_repository.has_undelegable_rules(
        session, server_id, user_id, role_id
    ):
        raise HTTPException(status_code=403, detail="Missing required permission")


async def _require_reorder_grant_ceiling(
    session: AsyncSession,
    *,
    server_id: UUID,
    user_id: UUID,
    roles: list[Role],
    is_owner: bool,
    actor_permissions: set[str],
) -> dict[UUID, set[str]]:
    """Keep a limited manager from reordering authority they cannot delegate.

    Reordering changes which channel rule wins, so every crossed role matters,
    not only the dragged role. Explicit server grants and channel rule names are
    checked in bulk; owners and administrators retain only this grant-ceiling
    bypass and remain subject to the hierarchy ceiling when they are not owners.
    """
    role_ids = [role.id for role in roles]
    permissions_by_role = await role_repository.read_role_permissions_by_role(session, role_ids)
    if is_owner or "administrator" in actor_permissions:
        return permissions_by_role
    if any(not grants.issubset(actor_permissions) for grants in permissions_by_role.values()):
        raise HTTPException(status_code=403, detail="Missing required permission")
    if await channel_permission_repository.has_undelegable_rules_for_roles(
        session, server_id, user_id, role_ids
    ):
        raise HTTPException(status_code=403, detail="Missing required permission")
    return permissions_by_role


async def _require_actor_not_removing_own_administrator(
    session: AsyncSession,
    server_id: UUID,
    user_id: UUID,
    role_id: UUID,
    current_permissions: set[str],
    desired_permissions: set[str],
) -> None:
    """Prevent the actor from stripping admin from a role in their current assignment.

    This guard follows the current membership-to-role assignment, not user history,
    and deliberately applies to owners and actors with a second administrator role.
    It does not block edits to another member's role or an unassigned role.
    """
    removes_administrator = (
        "administrator" in current_permissions and "administrator" not in desired_permissions
    )
    if removes_administrator and await role_repository.is_role_assigned_to_member(
        session, server_id, user_id, role_id
    ):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Cannot remove your own administrator permission",
        )


async def _resolve_role_permissions_for_edit(
    session: AsyncSession,
    *,
    server_id: UUID,
    role_id: UUID,
    user_id: UUID,
    request: ReplaceRolePermissionsRequest,
    is_owner: bool,
    actor_permissions: set[str],
) -> tuple[Role, set[str], set[str]]:
    """Load and authorize the target only after the actor passes the base policy.

    The server lock is already held. Resolve the role in that server, enforce both
    sides of the manager ceiling, then check the supplied revision before the
    no-op or own-administrator guard. This ordering avoids role discovery for an
    unauthorized actor and makes stale identical requests conflict consistently.
    The caller commits identical sets without changing grant or audit state.
    """
    role = await role_repository.find_role_for_update(session, server_id, role_id)
    if role is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Role not found")
    current_permissions = set(await role_repository.read_role_permissions(session, role.id))
    desired_permissions = set(request.permissions)
    _require_role_grant_ceiling(
        is_owner, actor_permissions, current_permissions, desired_permissions
    )
    await _require_role_channel_ceiling(
        session, user_id, server_id, role.id, is_owner, actor_permissions
    )
    if role.version != request.version:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Role version conflict")
    await _require_actor_not_removing_own_administrator(
        session,
        server_id,
        user_id,
        role.id,
        current_permissions,
        desired_permissions,
    )
    return role, current_permissions, desired_permissions


def _role_response(role: Role, permissions: list[str], default_role_id: UUID) -> RoleResponse:
    """Project owned role data to the common object without assignment metadata.

    Grants are explicit permission rows, not the actor's effective union. The
    default marker comes from current server state and is not stored on Role.
    """
    return RoleResponse(
        id=role.id,
        server_id=role.server_id,
        name=role.name,
        permissions=sorted(set(permissions)),
        hierarchy_position=role.hierarchy_position,
        version=role.version,
        is_default=role.id == default_role_id,
    )


async def _commit_role_response(
    session: AsyncSession,
    role: Role,
    permissions: set[str],
    default_role_id: UUID,
) -> RoleResponse:
    """Detach a complete role projection before releasing the mutation fence.

    Building the response before commit keeps its grants, revision, and default
    marker tied to the locked state. The caller returns it only after commit, so a
    successful response cannot describe uncommitted replacement work.
    """
    response = _role_response(role, sorted(permissions), default_role_id)
    await session.commit()
    return response


async def create_role(
    session: AsyncSession,
    user_id: UUID,
    server_id: UUID,
    request: CreateRoleRequest,
) -> RoleResponse:
    """Create a committed, unassigned, non-default role with the fixed baseline.

    The active server row is locked before membership or grants are read, so a
    manager revoked while waiting cannot use stale authority and concurrent
    creators allocate distinct tail positions. Role and grant rows commit before
    the response is returned; failures retain their cause and session cleanup
    rolls back unfinished work. This operation does not assign a member or emit
    an access event because it changes no current effective access. It does
    record a live event in the same transaction so connected members see the
    new role without re-reading the catalog.
    """
    server = await role_repository.lock_server(session, server_id)
    if server is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Server not found")
    await _require_active_member(session, user_id, server_id)
    is_owner, permissions = await repository.get_effective_permissions(session, server_id, user_id)
    if not _may_create_role(is_owner, permissions):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Missing required permission",
        )
    initial_permissions = sorted(_INITIAL_ROLE_PERMISSIONS)
    role = await role_repository.insert_role(session, server, request.name, initial_permissions)
    response = _role_response(role, initial_permissions, server.default_role_id)
    record_live_event(
        session,
        server,
        SERVER_MEMBERS,
        "server.role.created",
        {"role": response.model_dump(mode="json")},
    )
    await session.commit()
    log_action("Role created", server_id=server_id, role_id=role.id, actor_user_id=user_id)
    return response


async def select_default_role(
    session: AsyncSession,
    user_id: UUID,
    server_id: UUID,
    request: SelectDefaultRoleRequest,
) -> RoleResponse:
    """Select a same-server role for later joins after fresh locked checks.

    The server row fence orders selection with invitation joins and cooperating
    role writers. Membership and the actor's explicit grant union are read only
    after acquiring it; an owner or administrator bypasses the target-grant
    ceiling, while a manage_roles member may select only grants they already
    hold. This ordering hides target details from non-managers and makes even a
    repeated selection revalidate current authority.

    Only ``Server.default_role_id`` changes. Existing membership assignments,
    role versions, ``access_version``, and permission events remain untouched;
    a join before the commit gets the old role and a join after gets the new
    role. The session commits before success and retains rollback ownership on
    persistence failure.
    """
    server = await role_repository.lock_server(session, server_id)
    if server is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Server not found")
    await _require_active_member(session, user_id, server_id)
    is_owner, permissions = await repository.get_effective_permissions(session, server_id, user_id)
    owner_or_admin = is_owner or "administrator" in permissions
    if not owner_or_admin and "manage_roles" not in permissions:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Missing required permission",
        )
    role = await role_repository.find_role(session, server_id, request.role_id)
    if role is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Role not found")
    role_permissions = await role_repository.read_role_permissions(session, role.id)
    if not owner_or_admin and not set(role_permissions).issubset(permissions):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Missing required permission",
        )
    await _require_role_channel_ceiling(session, user_id, server_id, role.id, is_owner, permissions)
    changed = server.default_role_id != role.id
    if changed:
        await role_repository.set_default_role(session, server, role.id)
        record_live_event(
            session,
            server,
            SERVER_MEMBERS,
            "server.default_role.selected",
            {"role_id": str(role.id)},
        )
    response = _role_response(role, role_permissions, server.default_role_id)
    await session.commit()
    if changed:
        log_action(
            "Default role selected", server_id=server_id, role_id=role.id, actor_user_id=user_id
        )
    return response


async def delete_role(
    session: AsyncSession,
    user_id: UUID,
    server_id: UUID,
    role_id: UUID,
    request: DeleteRoleRequest,
) -> None:
    """Delete one current non-default role after fresh, scoped authorization.

    The active-server fence comes first so membership, the actor's grant union,
    target grants, default pointer, and role revision are checked after any wait.
    Owners and administrators bypass only the grant ceiling; a limited manager
    must already hold every explicit target grant. The selected default is
    rejected before a stale revision, and holding the target role does not add a
    separate self-deletion ban. The repository removes restricted children and
    stages one conservative access-version event in this transaction. Commit
    precedes success; rollback covers cleanup, version, and intent on failure.
    Pending publication and already-running access decisions are not completed
    by this HTTP command.
    """
    server = await role_repository.lock_server(session, server_id)
    if server is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Server not found")
    await _require_active_member(session, user_id, server_id)
    is_owner, permissions = await repository.get_effective_permissions(session, server_id, user_id)
    owner_or_admin = is_owner or "administrator" in permissions
    if not owner_or_admin and "manage_roles" not in permissions:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Missing required permission",
        )
    role = await role_repository.lock_role_for_deletion(session, server_id, role_id)
    if role is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Role not found")
    role_permissions = await role_repository.read_role_permissions(session, role.id)
    if not owner_or_admin and not set(role_permissions).issubset(permissions):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Missing required permission",
        )
    await _require_role_channel_ceiling(session, user_id, server_id, role.id, is_owner, permissions)
    if server.default_role_id == role.id:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Default role cannot be deleted",
        )
    if role.version != request.version:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Role version conflict")
    await role_repository.delete_role(session, server, role, user_id)
    record_live_event(
        session,
        server,
        SERVER_MEMBERS,
        "server.role.deleted",
        {"role_id": str(role_id), "access_version": str(server.access_version)},
    )
    await session.commit()
    log_action("Role deleted", server_id=server_id, role_id=role_id, actor_user_id=user_id)


async def replace_role_permissions(
    session: AsyncSession,
    user_id: UUID,
    server_id: UUID,
    role_id: UUID,
    request: ReplaceRolePermissionsRequest,
) -> RoleResponse:
    """Replace one role's explicit grants under the active server mutation fence.

    The server lock comes first so membership, authority, current grants, target
    revision, and the actor's present assignment are re-read after any wait. A stale
    version conflicts before the no-op path; a real change increments the role and
    server versions and stages one outbox row in the same transaction. Fresh access
    queries then see committed grants, while broker delivery and client refresh stay
    asynchronous and are not part of this response guarantee. The server version is
    not a lease for already-running decisions and the event does not promise socket
    eviction or client refresh.
    """
    server = await role_repository.lock_server(session, server_id)
    if server is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Server not found")
    await _require_active_member(session, user_id, server_id)
    is_owner, actor_permissions = await repository.get_effective_permissions(
        session, server_id, user_id
    )
    _require_role_edit_authority(is_owner, actor_permissions)
    role, current_permissions, desired_permissions = await _resolve_role_permissions_for_edit(
        session,
        server_id=server_id,
        role_id=role_id,
        user_id=user_id,
        request=request,
        is_owner=is_owner,
        actor_permissions=actor_permissions,
    )
    if current_permissions == desired_permissions:
        return await _commit_role_response(
            session, role, current_permissions, server.default_role_id
        )

    changed_at = datetime.now(UTC)
    await role_repository.replace_role_permissions_and_record_event(
        session,
        server=server,
        role=role,
        actor_user_id=user_id,
        permissions=sorted(desired_permissions),
        changed_at=changed_at,
    )
    updated = _role_response(role, sorted(desired_permissions), server.default_role_id)
    record_live_event(
        session,
        server,
        SERVER_MEMBERS,
        "server.role.updated",
        {"role": updated.model_dump(mode="json"), "access_version": str(server.access_version)},
    )
    response = await _commit_role_response(
        session, role, desired_permissions, server.default_role_id
    )
    log_action(
        "Role permissions replaced", server_id=server_id, role_id=role_id, actor_user_id=user_id
    )
    return response


async def reorder_role(
    session: AsyncSession,
    user_id: UUID,
    server_id: UUID,
    request: ReorderRoleRequest,
) -> ReorderRoleResponse:
    """Move one positive role under current authority and hierarchy ceilings.

    The active server fence serializes the entire command. The observed access
    revision is checked after actor authorization but before target disclosure.
    Owners may move any positive role. Every other administrator or role manager
    may move only roles strictly below their strongest positive assignment and
    may not place one at or above that ceiling. Limited managers must also be
    able to delegate every crossed role's explicit server and channel powers.

    A real move permutes existing positions, advances every affected role
    revision, advances the server access revision once, and records one ordinary
    permission invalidation. An already-satisfied relative order commits no
    version or event change but still revalidates all current policy.
    """
    server = await role_repository.lock_server(session, server_id)
    if server is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Server not found")
    await _require_active_member(session, user_id, server_id)
    is_owner, actor_permissions = await repository.get_effective_permissions(
        session, server_id, user_id
    )
    _require_role_edit_authority(is_owner, actor_permissions)
    if str(server.access_version) != request.access_version:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Role order version conflict",
        )

    ordered_roles = await role_repository.lock_ordered_roles(session, server_id)
    by_id = {role.id: role for role in ordered_roles}
    role = by_id.get(request.role_id)
    if role is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Role not found")
    if role.hierarchy_position == 0:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Base role cannot be reordered",
        )

    before_role = None
    if request.before_role_id is not None:
        before_role = by_id.get(request.before_role_id)
        if before_role is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Role not found")
        if before_role.hierarchy_position == 0:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Base role cannot be an order reference",
            )

    positive_roles = [item for item in ordered_roles if item.hierarchy_position > 0]
    if not is_owner:
        ceiling = await role_repository.strongest_assigned_role_position(
            session, server_id, user_id
        )
        if (
            ceiling is None
            or role.hierarchy_position <= ceiling
            or (before_role is not None and before_role.hierarchy_position <= ceiling)
        ):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Cannot reorder a role at or above your hierarchy",
            )

    reordered = [item for item in positive_roles if item.id != role.id]
    new_index = (
        len(reordered)
        if before_role is None
        else next(index for index, item in enumerate(reordered) if item.id == before_role.id)
    )
    reordered.insert(new_index, role)
    old_index = positive_roles.index(role)
    affected = positive_roles[min(old_index, new_index) : max(old_index, new_index) + 1]
    permissions_by_role = await _require_reorder_grant_ceiling(
        session,
        server_id=server_id,
        user_id=user_id,
        roles=affected,
        is_owner=is_owner,
        actor_permissions=actor_permissions,
    )

    moved = [item.id for item in positive_roles] != [item.id for item in reordered]
    if moved:
        try:
            await role_repository.reorder_roles_and_record_event(
                session,
                server=server,
                current_roles=positive_roles,
                moved_role=role,
                new_index=new_index,
                actor_user_id=user_id,
                changed_at=datetime.now(UTC),
            )
        except OverflowError as exc:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Role version exhausted",
            ) from exc
        record_live_event(
            session,
            server,
            SERVER_MEMBERS,
            "server.role.reordered",
            {
                "roles": [
                    {
                        "id": str(item.id),
                        "hierarchy_position": item.hierarchy_position,
                        "version": item.version,
                    }
                    for item in positive_roles
                ],
                "access_version": str(server.access_version),
            },
        )

    role_permissions = permissions_by_role.get(role.id)
    if role_permissions is None:
        role_permissions = set(await role_repository.read_role_permissions(session, role.id))
    response = ReorderRoleResponse(
        role=_role_response(role, sorted(role_permissions), server.default_role_id),
        access_version=str(server.access_version),
    )
    await session.commit()
    if moved:
        log_action("Role reordered", server_id=server_id, role_id=role.id, actor_user_id=user_id)
    return response


async def list_roles(
    session: AsyncSession,
    user_id: UUID,
    server_id: UUID,
    limit: int = 50,
    cursor: UUID | None = None,
) -> RoleListResponse:
    """Return a bounded current catalog to any current member.

    Membership is checked before resolving the UUID anchor. Each page reflects
    its own query state; the cursor is only an ordering position and a removed
    anchor requires the caller to restart from the first page. The access revision
    is read after the role rows, so a concurrent reorder yields either the matching
    revision or a conservative newer value that makes the client restart.
    """
    server = await _require_active_member(session, user_id, server_id)
    anchor = None
    if cursor is not None:
        anchor = await role_repository.find_role(session, server_id, cursor)
        if anchor is None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Invalid role list cursor",
            )
    roles, grants, has_more = await role_repository.read_role_page(
        session, server_id, limit, anchor
    )
    response_roles = [
        _role_response(role, grants[role.id], server.default_role_id) for role in roles
    ]
    next_cursor = response_roles[-1].id if has_more and response_roles else None
    access_version = await role_repository.read_server_access_version(session, server_id)
    if access_version is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Server not found")
    return RoleListResponse(
        roles=response_roles,
        access_version=str(access_version),
        next_cursor=next_cursor,
    )


async def list_role_members(
    session: AsyncSession,
    user_id: UUID,
    server_id: UUID,
    role_id: UUID,
    limit: int = 50,
    cursor: UUID | None = None,
) -> RoleMemberListResponse:
    """List explicit assignments after current member-management checks.

    Membership, active-server status, and owner/administrator/manage_roles
    authority are checked before the role or cursor so denied actors cannot
    discover either target. Enumeration has no mutation grant ceiling because
    reading does not delegate a role's permissions. The result exposes only
    current membership and user references; the membership UUID ties an
    assignment to one incarnation, so leaving and rejoining does not restore it.
    Each page rechecks authority and current assignments independently. A change
    can invalidate the cursor, and the listing is neither a snapshot nor a lease.
    """
    await _require_role_manager(session, user_id, server_id)
    role = await role_repository.find_role(session, server_id, role_id)
    if role is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Role not found")

    if cursor is not None:
        anchor = await role_repository.find_role_member_cursor(session, server_id, role_id, cursor)
        if anchor is None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Invalid role member list cursor",
            )

    rows = await role_repository.read_role_member_page(session, server_id, role_id, limit, cursor)
    has_more = len(rows) > limit
    selected = rows[:limit]
    members = [
        RoleMemberResponse(membership_id=membership_id, user_id=member_user_id)
        for membership_id, member_user_id in selected
    ]
    next_cursor = members[-1].membership_id if has_more and members else None
    return RoleMemberListResponse(members=members, next_cursor=next_cursor)


async def _lock_member_role_context(
    session: AsyncSession,
    user_id: UUID,
    server_id: UUID,
    membership_id: UUID,
    role_id: UUID,
) -> tuple[Server, Membership, Role]:
    """Lock scoped child rows only after checking actor authority.

    The server row serializes assignment, grant, membership, and suspension
    changes. The adapter then locks actor and target memberships in UUID order,
    followed by the target role. Authority is re-read after each child-lock
    wait; missing targets are reported only to an actor who still may manage roles.
    """
    server = await role_repository.lock_server(session, server_id)
    if server is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Server not found")
    await _require_role_manager(session, user_id, server_id)

    actor_membership, target_membership = await role_repository.lock_assignment_memberships(
        session, server_id, user_id, membership_id
    )
    is_owner, actor_permissions = await _require_role_manager(session, user_id, server_id)
    if actor_membership is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Server not found")
    if target_membership is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Member not found")

    role = await role_repository.lock_role(session, server_id, role_id)
    is_owner, actor_permissions = await _require_role_manager(session, user_id, server_id)
    if role is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Role not found")
    role_permissions = await role_repository.read_role_permissions(session, role.id)
    _check_assignment_grant_ceiling(is_owner, actor_permissions, set(role_permissions))
    await _require_role_channel_ceiling(
        session, user_id, server_id, role.id, is_owner, actor_permissions
    )
    return server, target_membership, role


async def _commit_member_role_result(
    session: AsyncSession,
    server: Server,
    membership: Membership,
    role: Role,
    assigned: bool,
) -> MemberRoleResponse:
    """Return the bounded result only after ending the request transaction."""
    response = MemberRoleResponse(
        server_id=server.id,
        membership_id=membership.id,
        role_id=role.id,
        assigned=assigned,
        access_version=server.access_version,
    )
    await session.commit()
    return response


async def _change_member_role(
    session: AsyncSession,
    user_id: UUID,
    server_id: UUID,
    membership_id: UUID,
    role_id: UUID,
    *,
    assigned: bool,
) -> MemberRoleResponse:
    """Apply one checked assignment transition and commit its invalidation intent.

    The target is a current membership incarnation, not a user ID. Server and
    child-row locks serialize retries; after the assignment lock, authority and
    the limited-manager grant ceiling are checked again before a no-op or write.
    A real pair change, one ``access_version`` increment, and one pending outbox
    row commit together. Fresh access queries see the commit, but this snapshot
    does not revoke an in-flight request or publish to downstream consumers.
    """
    server, target, role = await _lock_member_role_context(
        session, user_id, server_id, membership_id, role_id
    )
    assignment = await role_repository.lock_assignment(session, server_id, target.id, role.id)
    is_owner, actor_permissions = await _require_role_manager(session, user_id, server_id)
    role_permissions = await role_repository.read_role_permissions(session, role.id)
    _check_assignment_grant_ceiling(is_owner, actor_permissions, set(role_permissions))

    if assigned == (assignment is not None):
        return await _commit_member_role_result(session, server, target, role, assigned)

    changed_at = datetime.now(UTC).isoformat(timespec="microseconds").replace("+00:00", "Z")
    await role_repository.persist_assignment_change(
        session,
        server,
        target.id,
        role.id,
        user_id,
        assigned,
        assignment,
        changed_at,
    )
    await session.flush()
    role_ids = await session.scalars(
        select(MembershipRole.role_id)
        .where(MembershipRole.membership_id == target.id)
        .order_by(MembershipRole.role_id)
    )
    record_live_event(
        session,
        server,
        SERVER_MEMBERS,
        "server.member.roles_updated",
        {
            "user_id": str(target.user_id),
            "membership_id": str(target.id),
            "role_ids": [str(item) for item in role_ids],
            "access_version": str(server.access_version),
        },
    )
    response = await _commit_member_role_result(session, server, target, role, assigned)
    log_action(
        "Member role assigned" if assigned else "Member role removed",
        server_id=server_id,
        membership_id=target.id,
        role_id=role.id,
        actor_user_id=user_id,
    )
    return response


async def assign_role(
    session: AsyncSession,
    user_id: UUID,
    server_id: UUID,
    membership_id: UUID,
    role_id: UUID,
) -> MemberRoleResponse:
    """Grant one explicit role to a current same-server membership incarnation.

    The service checks current role-management authority and the role's grant
    ceiling before it accepts an existing pair as a no-op. The successful
    response follows commit of any real assignment and access intent.
    """
    return await _change_member_role(
        session, user_id, server_id, membership_id, role_id, assigned=True
    )


async def remove_role(
    session: AsyncSession,
    user_id: UUID,
    server_id: UUID,
    membership_id: UUID,
    role_id: UUID,
) -> MemberRoleResponse:
    """Remove one explicit role without altering the membership or other roles.

    Remaining role grants continue to form the member's effective union, and
    the selected default has no implicit assignment. An absent pair succeeds
    only after the same current authority, target, and grant-ceiling checks.
    """
    return await _change_member_role(
        session, user_id, server_id, membership_id, role_id, assigned=False
    )
