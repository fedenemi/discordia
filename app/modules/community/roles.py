"""Apply current member policy for role creation, catalogs, and assignments.

Routers delegate transport validation here, and persistence stays in
``role_repository``. Role mutations take the server fence before checking the
actor or resolving targets. Assignment changes commit with their access-version
and outbox intent, while default selection changes only future-join policy.
Catalog reads check membership before looking up role data.
"""

from datetime import UTC, datetime
from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.community import repository, role_repository
from app.modules.community.models import Membership, Role, Server
from app.modules.community.schemas import (
    CreateRoleRequest,
    MemberRoleResponse,
    RoleListResponse,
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

    Call this before resolving a cursor or returning role metadata, so neither
    endpoint becomes a way to discover an inaccessible community or role ID.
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
    an access event because it changes no current effective access.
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
    await session.commit()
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
    if server.default_role_id != role.id:
        await role_repository.set_default_role(session, server, role.id)
    response = _role_response(role, role_permissions, server.default_role_id)
    await session.commit()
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
    anchor requires the caller to restart from the first page.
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
    return RoleListResponse(roles=response_roles, next_cursor=next_cursor)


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
    return await _commit_member_role_result(session, server, target, role, assigned)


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
