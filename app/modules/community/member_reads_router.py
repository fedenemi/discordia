"""Expose bodyless, Gateway-authenticated roster and privileged member reads.

These routes keep roster selection and privileged role metadata separate from the
existing community router, which already owns the unrelated navigation and
mutation endpoints. They validate bounded transport input, pass only the
trusted Gateway identity to the application service, and keep scoped successes
and expected failures out of shared caches.
"""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import get_session
from app.modules.community.deps import get_current_user_id
from app.modules.community.member_reads import list_role_management_members, read_member_roles
from app.modules.community.schemas import (
    MemberReadQuery,
    MemberRoleSnapshotPage,
    RoleManagementMemberPage,
)

router = APIRouter()

CurrentUserId = Annotated[UUID, Depends(get_current_user_id)]
DbSession = Annotated[AsyncSession, Depends(get_session)]


@router.get(
    "/{server_id}/members",
    response_model=RoleManagementMemberPage,
    summary="List current server members for role management or moderation",
    description=(
        "Require the current owner, administrator, manage_roles, or ban_members grant. "
        "Roster access grants no member-role or permission-detail access. Return current "
        "membership IDs and user IDs in ascending (joined_at, membership UUID) order, "
        "including members without assignments. Each page is one database snapshot; no "
        "roster lock survives between requests. Continue with next_cursor only at the same "
        "access_version and restart when a continuation conflicts or loses its anchor."
    ),
    responses={
        401: {"description": "Invalid trusted Gateway identity"},
        403: {"description": "Missing required permission"},
        404: {"description": "Server not found"},
        409: {"description": "Member read version conflict; restart from the first page"},
        422: {"description": "Invalid query, UUID path parameter, or member read cursor"},
    },
)
async def list_role_management_members_endpoint(
    server_id: UUID,
    query: Annotated[MemberReadQuery, Query()],
    user_id: CurrentUserId,
    session: DbSession,
    response: Response,
) -> RoleManagementMemberPage:
    """Pass only the trusted actor and validated page fields to the service."""
    result = await list_role_management_members(
        session, user_id, server_id, limit=query.limit, cursor=query.cursor
    )
    response.headers["Cache-Control"] = "no-store"
    return result


@router.get(
    "/{server_id}/members/{membership_id}/roles",
    response_model=MemberRoleSnapshotPage,
    summary="Read a member's assigned roles and permission presentation",
    description=(
        "Require the current owner, administrator, or manage_roles grant. assigned_role_ids "
        "is one partial ascending UUID page; completeness requires every compatible page "
        "through next_cursor null, and the terminal page never includes IDs from earlier "
        "pages. permission_presentation is the complete current server grant union, evaluated "
        "at one PostgreSQL instant. Its eligibility is not a channel or operation decision, "
        "and natural mute expiry may change it without changing access_version."
    ),
    responses={
        401: {"description": "Invalid trusted Gateway identity"},
        403: {"description": "Missing required permission"},
        404: {"description": "Server or member not found"},
        409: {"description": "Member read version conflict; discard pages and restart"},
        422: {"description": "Invalid query, UUID path parameter, or member read cursor"},
    },
)
async def read_member_roles_endpoint(
    server_id: UUID,
    membership_id: UUID,
    query: Annotated[MemberReadQuery, Query()],
    user_id: CurrentUserId,
    session: DbSession,
    response: Response,
) -> MemberRoleSnapshotPage:
    """Return the selected member snapshot without caching or client actor inputs."""
    result = await read_member_roles(
        session,
        user_id,
        server_id,
        membership_id,
        limit=query.limit,
        cursor=query.cursor,
    )
    response.headers["Cache-Control"] = "no-store"
    return result
