"""Authorize complete per-role channel edits without changing global role grants.

HTTP owns shape validation. This service reuses current role-management authority
and the shared server fence, while the repository owns SQL and staged invalidation.
The independent channel revision prevents stale forms, including after a clear;
neither an HTTP success nor an access revision promises broker completion.
"""

from uuid import UUID

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.action_log import log_action
from app.db.transactions import read_only_repeatable_read
from app.modules.community import channel_permission_repository as repository
from app.modules.community import role_repository, roles
from app.modules.community.channel_permission_schemas import (
    ChannelRoleOverrideResponse,
    ReplaceChannelRoleOverrideRequest,
)
from app.modules.community.models import Channel, Server


async def _resolve_targets(session: AsyncSession, server_id: UUID, channel_id: UUID, role_id: UUID):
    """Resolve same-server targets only after management authority is established."""
    channel = await repository.find_channel(session, server_id, channel_id)
    if channel is None:
        raise HTTPException(status_code=404, detail="Channel not found")
    role = await role_repository.find_role(session, server_id, role_id)
    if role is None:
        raise HTTPException(status_code=404, detail="Role not found")
    return channel, role


def _response(server: Server, channel: Channel, role_id: UUID, allow: list[str], deny: list[str]):
    """Capture the coherent revisions before commit releases the mutation fence."""
    return ChannelRoleOverrideResponse(
        server_id=server.id,
        channel_id=channel.id,
        role_id=role_id,
        allow=allow,
        deny=deny,
        version=str(channel.permissions_version),
        access_version=str(server.access_version),
    )


async def read_channel_role_override(
    session: AsyncSession,
    user_id: UUID,
    server_id: UUID,
    channel_id: UUID,
    role_id: UUID,
) -> ChannelRoleOverrideResponse:
    """Read a pair and both revisions in one non-locking, read-only snapshot.

    Read authority follows existing role administration without applying a mutation
    ceiling. An absent pair inherits; a missing or foreign target does not. The
    snapshot is released even on cancellation and grants no future write authority.
    """
    async with read_only_repeatable_read(session):
        server = await roles._require_active_member(session, user_id, server_id)
        await roles._require_role_manager(session, user_id, server_id)
        channel, _ = await _resolve_targets(session, server_id, channel_id, role_id)
        allow, deny = await repository.read_rules(session, server_id, channel_id, role_id)
        return _response(server, channel, role_id, allow, deny)


async def _require_edit_ceiling(
    session: AsyncSession,
    user_id: UUID,
    server_id: UUID,
    channel: Channel,
    role_id: UUID,
    is_owner: bool,
    actor_permissions: set[str],
    named: set[str],
) -> None:
    """Check old and desired rule powers, including grants revealed by a clear.

    Owners/admins retain the established bypass. Limited managers need the role's
    ordinary grants, named server grants and current usable channel permissions.
    A deny on the manager therefore cannot be bypassed by editing another role.
    """
    if is_owner or "administrator" in actor_permissions:
        return
    target = set(await role_repository.read_role_permissions(session, role_id))
    roles._require_role_grant_ceiling(False, actor_permissions, target | named, named)
    if await repository.has_unusable_permissions(
        session,
        server_id,
        user_id,
        channel.id,
        named,
    ):
        raise HTTPException(status_code=403, detail="Missing required permission")


def _validate_channel_edit(channel: Channel, request: ReplaceChannelRoleOverrideRequest) -> None:
    """Reject channel-kind mismatches and stale revisions before no-op recognition."""
    named = set(request.allow) | set(request.deny)
    other_kind = (
        {"connect_voice", "speak"}
        if channel.kind == "text"
        else {
            "send_messages",
            "manage_messages",
            "add_reactions",
        }
    )
    if named & other_kind:
        raise HTTPException(status_code=422, detail="Invalid channel permission for channel kind")
    if int(request.version) != channel.permissions_version:
        raise HTTPException(status_code=409, detail="Channel permissions version conflict")


async def replace_channel_role_override(
    session: AsyncSession,
    user_id: UUID,
    server_id: UUID,
    channel_id: UUID,
    role_id: UUID,
    request: ReplaceChannelRoleOverrideRequest,
) -> ChannelRoleOverrideResponse:
    """Commit a freshly authorized replacement and its ordinary invalidation.

    All cooperating role, membership, suspension and deletion writers share this
    server-first fence. Authority and targets are re-read after waiting, then the
    revision is checked before accepting a no-op. A real edit advances only the
    channel permission revision and server access fence, never role or metadata
    revisions. Response loss is uncertain; clients reconcile by reading current
    state rather than automatically retrying a write.
    """
    server = await role_repository.lock_server(session, server_id)
    if server is None:
        raise HTTPException(status_code=404, detail="Server not found")
    is_owner, actor_permissions = await roles._require_role_manager(session, user_id, server_id)
    channel, _ = await _resolve_targets(session, server_id, channel_id, role_id)
    old_allow, old_deny = await repository.read_rules(session, server_id, channel_id, role_id)
    named = set(old_allow + old_deny + request.allow + request.deny)
    await _require_edit_ceiling(
        session, user_id, server_id, channel, role_id, is_owner, actor_permissions, named
    )
    _validate_channel_edit(channel, request)
    changed = (old_allow, old_deny) != (request.allow, request.deny)
    if changed:
        if max(channel.permissions_version, server.access_version) == 2**63 - 1:
            raise HTTPException(status_code=409, detail="Channel permissions version exhausted")
        await repository.replace_rules(
            session, server, channel, role_id, user_id, request.allow, request.deny
        )
    response = _response(server, channel, role_id, request.allow, request.deny)
    await session.commit()
    if changed:
        log_action(
            "Channel role override replaced",
            server_id=server_id,
            channel_id=channel_id,
            role_id=role_id,
            actor_user_id=user_id,
        )
    return response
