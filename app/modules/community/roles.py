"""Apply current member policy for role creation, permission edits, and catalog reads.

Routers delegate transport validation here, and persistence stays in
``role_repository``. A creation checks authority only after taking the server
fence; a catalog read checks membership before looking up its cursor or role data.
Permission replacement rechecks current authority under that same fence, then
commits grants, role and server versions, and one invalidation intent atomically.
"""

from datetime import UTC, datetime
from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.community import repository, role_repository
from app.modules.community.models import Role, Server
from app.modules.community.schemas import (
    CreateRoleRequest,
    ReplaceRolePermissionsRequest,
    RoleListResponse,
    RoleResponse,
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
    current_permissions = await role_repository.read_role_permissions(session, role.id)
    desired_permissions = set(request.permissions)
    _require_role_grant_ceiling(
        is_owner, actor_permissions, current_permissions, desired_permissions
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
    return await _commit_role_response(session, role, desired_permissions, server.default_role_id)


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
        anchor = await role_repository.find_role_cursor(session, server_id, cursor)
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
