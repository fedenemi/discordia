"""Authorize and assemble current member and privileged role-assignment reads.

The public router supplies a trusted Gateway actor and bounded query values;
this application service owns roster and role-read policy, page completeness, and
the snapshot shared by identity, revision, assignments, and permission
presentation. It reads the existing membership, assignment, grant, ownership,
and mute rows without taking the mutation fence or writing audit or event state.
"""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.community import repository, role_repository
from app.modules.community.models import Server
from app.modules.community.roles import _may_manage_roles
from app.modules.community.schemas import (
    MemberPermissionEligibility,
    MemberPermissionPresentation,
    MemberReadCursor,
    MemberRoleSnapshotPage,
    RoleManagementMember,
    RoleManagementMemberPage,
    decode_member_read_cursor,
    encode_member_read_cursor,
)

_READ_ONLY_REPEATABLE_READ = "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY"


@asynccontextmanager
async def _member_read_snapshot(session: AsyncSession) -> AsyncIterator[None]:
    """Own one repeatable-read, read-only transaction and always release its connection.

    Actor authorization and every protected projection must share a database
    snapshot, so PostgreSQL transaction settings are the first command after
    begin and precede the first data query. A successful response is still a
    read: rollback ends the operation-scoped transaction without changing
    engine-wide isolation or leaving the pooled connection checked out. The
    ``finally`` path also handles domain errors, database errors, and request
    cancellation.
    """
    try:
        await session.begin()
        await session.execute(text(_READ_ONLY_REPEATABLE_READ))
        yield
    finally:
        await session.rollback()


async def _require_member_reader(
    session: AsyncSession,
    user_id: UUID,
    server_id: UUID,
    *,
    allow_ban_members: bool = False,
) -> tuple[Server, UUID]:
    """Authorize the actor before any protected target or cursor lookup.

    ``find_server_for_member`` hides missing, suspended, and nonmember servers.
    The maintained effective-grant helper and ``roles._may_manage_roles`` apply
    the owner/administrator/manage_roles rule without the mutation delegation
    ceiling. Only identity-only roster enumeration opts into ban_members access;
    selected-member assignments and permission presentation remain privileged.
    This read never decides target hierarchy or authorizes a ban command. Only
    after authority passes is the actor incarnation read for cursor binding.
    """
    server = await repository.find_server_for_member(session, user_id, server_id)
    if server is None:
        raise HTTPException(status_code=404, detail="Server not found")
    is_owner, permissions = await repository.get_effective_permissions(session, server_id, user_id)
    if not (
        _may_manage_roles(is_owner, permissions)
        or (allow_ban_members and "ban_members" in permissions)
    ):
        raise HTTPException(status_code=403, detail="Missing required permission")
    actor_membership_id = await role_repository.find_member_read_actor_membership_id(
        session, server_id, user_id
    )
    if actor_membership_id is None:
        raise HTTPException(status_code=404, detail="Server not found")
    return server, actor_membership_id


def _resolve_cursor(
    value: str | None,
    kind: str,
    server_id: UUID,
    actor_membership_id: UUID,
    membership_id: UUID | None,
    access_version: str,
) -> MemberReadCursor | None:
    """Validate cursor identity first, then report a compatible-version conflict.

    Cursor scope and incarnation are position metadata, not authorization. The
    service runs this only after actor policy and, for the selected-member
    route, path-target resolution. A version conflict is checked before anchor
    existence so supported mutations consistently require a full restart.
    """
    if value is None:
        return None
    try:
        cursor = decode_member_read_cursor(value)
    except ValueError:
        raise HTTPException(status_code=422, detail="Invalid member read cursor") from None
    if (
        cursor.kind != kind
        or cursor.server_id != server_id
        or cursor.actor_membership_id != actor_membership_id
        or cursor.membership_id != membership_id
    ):
        raise HTTPException(status_code=422, detail="Invalid member read cursor")
    if cursor.access_version != access_version:
        raise HTTPException(status_code=409, detail="Member read version conflict")
    return cursor


def _member_permission_presentation(
    grants: set[str],
    is_owner: bool,
    mute_expires_at: datetime | None,
    evaluated_at: datetime,
) -> MemberPermissionPresentation:
    """Apply existing server grant prerequisites and the current mute restriction.

    Owner and explicit administrator status bypass ordinary grant checks, but
    an active mute still restricts send and speak. This projection deliberately
    does not decide channel kind, hierarchy, delegation, or a specific operation.
    """
    is_administrator = "administrator" in grants
    muted = mute_expires_at is not None
    eligibility = MemberPermissionEligibility(
        ban_members=repository.can_server_permission(
            grants, "ban_members", is_owner, is_administrator
        ),
        connect_voice=repository.can_connect_voice(grants, is_owner, is_administrator),
        create_invites=repository.can_server_permission(
            grants, "create_invites", is_owner, is_administrator
        ),
        manage_channels=repository.can_server_permission(
            grants, "manage_channels", is_owner, is_administrator
        ),
        manage_messages=repository.can_manage_messages(grants, is_owner, is_administrator),
        manage_roles=repository.can_server_permission(
            grants, "manage_roles", is_owner, is_administrator
        ),
        send_messages=repository.can_send_messages(grants, is_owner, is_administrator, muted=muted),
        speak=repository.can_speak(grants, is_owner, is_administrator, muted=muted),
        view_channels=repository.can_view_channels(grants, is_owner, is_administrator),
    )
    restricted = ["send_messages", "speak"] if muted else []
    expiry = mute_expires_at.astimezone(UTC) if mute_expires_at is not None else None
    return MemberPermissionPresentation(
        scope="server",
        explicit_grants=sorted(grants),
        is_owner=is_owner,
        is_administrator=is_administrator,
        eligibility=eligibility,
        restricted_permissions=restricted,
        mute_expires_at=expiry,
        evaluated_at=evaluated_at.astimezone(UTC),
    )


async def _read_member_role_id_page(
    session: AsyncSession,
    server_id: UUID,
    actor_membership_id: UUID,
    membership_id: UUID,
    version: str,
    limit: int,
    cursor_value: str | None,
) -> tuple[list[UUID], str | None]:
    """Resolve one compatible assignment position and return its bounded page.

    The cursor's target and revision are checked before its anchor. The anchor
    must still be an assignment on this exact membership, so direct deletion or
    departure without a version increment cannot turn a stale position into a
    global role lookup.
    """
    position = _resolve_cursor(
        cursor_value, "member_roles", server_id, actor_membership_id, membership_id, version
    )
    anchor_role_id = None
    if position is not None:
        found = await role_repository.has_member_role_read_anchor(
            session, server_id, membership_id, position.anchor_id
        )
        if not found:
            raise HTTPException(status_code=422, detail="Invalid member read cursor")
        anchor_role_id = position.anchor_id
    role_ids, has_more = await role_repository.read_member_role_page(
        session, server_id, membership_id, limit, anchor_role_id
    )
    next_cursor = None
    if has_more:
        next_cursor = encode_member_read_cursor(
            MemberReadCursor(
                "member_roles",
                server_id,
                actor_membership_id,
                version,
                role_ids[-1],
                membership_id,
            )
        )
    return role_ids, next_cursor


async def list_role_management_members(
    session: AsyncSession,
    user_id: UUID,
    server_id: UUID,
    limit: int = 50,
    cursor: str | None = None,
) -> RoleManagementMemberPage:
    """Return one bounded roster page to a role manager or ban-authorized moderator.

    Each request owns a repeatable-read snapshot, while no roster lock survives
    between pages. The opaque cursor anchors ``(joined_at, id)`` inside this
    server and binds the actor incarnation and access version; a changed version
    or vanished anchor requires a fresh enumeration. The response intentionally
    contains no profile, email, account state, assignment, or moderation data.
    Ban-only readers gain target references without privileged role details;
    each ban command must still reauthorize current permission and hierarchy.
    """
    async with _member_read_snapshot(session):
        server, actor_membership_id = await _require_member_reader(
            session, user_id, server_id, allow_ban_members=True
        )
        version = str(server.access_version)
        position = _resolve_cursor(cursor, "members", server.id, actor_membership_id, None, version)
        anchor = None
        if position is not None:
            joined_at = await role_repository.find_member_read_anchor(
                session, server.id, position.anchor_id
            )
            if joined_at is None:
                raise HTTPException(status_code=422, detail="Invalid member read cursor")
            anchor = (joined_at, position.anchor_id)
        rows, has_more = await role_repository.read_member_read_page(
            session, server.id, limit, anchor
        )
        next_cursor = None
        if has_more:
            next_cursor = encode_member_read_cursor(
                MemberReadCursor(
                    "members", server.id, actor_membership_id, version, rows[-1][0], None
                )
            )
        return RoleManagementMemberPage(
            server_id=server.id,
            access_version=version,
            members=[RoleManagementMember(membership_id=mid, user_id=uid) for mid, uid in rows],
            next_cursor=next_cursor,
        )


async def read_member_roles(
    session: AsyncSession,
    user_id: UUID,
    server_id: UUID,
    membership_id: UUID,
    limit: int = 50,
    cursor: str | None = None,
) -> MemberRoleSnapshotPage:
    """Return a partial role-ID page and full current presentation for one member.

    The selected membership and every assignment, owner, grant, revision, and
    mute fact are read from one repeatable-read snapshot. Cursor compatibility
    applies to the ID page; grant union and presentation are complete on every
    page. Consumers assemble assignments only after every compatible page ends
    at ``next_cursor is null`` and treat presentation as time-dependent state.
    """
    async with _member_read_snapshot(session):
        server, actor_membership_id = await _require_member_reader(session, user_id, server_id)
        target = await role_repository.find_member_read_target(session, server.id, membership_id)
        if target is None:
            raise HTTPException(status_code=404, detail="Member not found")
        target_membership_id, target_user_id = target
        version = str(server.access_version)
        role_ids, next_cursor = await _read_member_role_id_page(
            session,
            server.id,
            actor_membership_id,
            target_membership_id,
            version,
            limit,
            cursor,
        )
        presentation = await _read_member_permission_presentation(
            session,
            server,
            target_membership_id,
            target_membership_id == server.owner_membership_id,
        )
        return MemberRoleSnapshotPage(
            server_id=server.id,
            membership_id=target_membership_id,
            user_id=target_user_id,
            access_version=version,
            assigned_role_ids=role_ids,
            permission_presentation=presentation,
            next_cursor=next_cursor,
        )


async def _read_member_permission_presentation(
    session: AsyncSession,
    server: Server,
    membership_id: UUID,
    is_owner: bool,
) -> MemberPermissionPresentation:
    """Project all current grants and one PostgreSQL-time mute decision.

    Grants are distinct and bounded by the database vocabulary, not by the
    role-ID page. PostgreSQL's captured clock is reused for the exclusive mute
    expiry comparison and exposed as ``evaluated_at``; natural expiry does not
    increment the server access version.
    """
    evaluated_at = await role_repository.read_member_read_clock(session)
    grants = await role_repository.read_member_read_grants(session, server.id, membership_id)
    mute_expires_at = await role_repository.read_member_mute_expiry(
        session, server.id, membership_id, evaluated_at
    )
    return _member_permission_presentation(grants, is_owner, mute_expires_at, evaluated_at)
