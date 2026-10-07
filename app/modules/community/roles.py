"""Apply current member policy for role creation, selection, catalog reads, and
deletion.

Routers delegate transport validation here, and persistence stays in
``role_repository``. Mutations take the shared server fence before checking
current authority; catalog reads check membership before looking up a cursor or
role data. Default selection changes future join policy without rewriting
current assignments or emitting an access-change event. Deletion checks the
default pointer and role revision before removing restricted child rows.
"""

from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.community import repository, role_repository
from app.modules.community.models import Role, Server
from app.modules.community.schemas import (
    CreateRoleRequest,
    DeleteRoleRequest,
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
    if server.default_role_id == role.id:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Default role cannot be deleted",
        )
    if role.version != request.version:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Role version conflict")
    await role_repository.delete_role(session, server, role, user_id)
    await session.commit()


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
