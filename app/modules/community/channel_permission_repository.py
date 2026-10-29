"""Persist channel exceptions under the caller's existing server mutation fence.

Readers use the same SQL access predicates as channel admission. Writers replace
one scoped pair and stage the ordinary server-wide invalidation in their own
transaction; this adapter never commits or interprets broker delivery as authority.
"""

from collections.abc import Collection
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import and_, delete, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.community import access_repository
from app.modules.community.channel_permission_schemas import CHANNEL_PERMISSIONS
from app.modules.community.models import (
    Channel,
    ChannelRoleOverride,
    CommunityOutbox,
    Membership,
    Server,
)


async def find_channel(session: AsyncSession, server_id: UUID, channel_id: UUID) -> Channel | None:
    """Resolve a channel inside an already authorized server, refreshing cached rows."""
    return await session.scalar(
        select(Channel)
        .where(Channel.server_id == server_id, Channel.id == channel_id)
        .execution_options(populate_existing=True)
    )


async def read_rules(
    session: AsyncSession,
    server_id: UUID,
    channel_id: UUID,
    role_id: UUID,
) -> tuple[list[str], list[str]]:
    """Read the complete bounded rule pair; no rows means full inheritance."""
    rows = (
        await session.execute(
            select(ChannelRoleOverride.permission, ChannelRoleOverride.effect)
            .where(
                ChannelRoleOverride.server_id == server_id,
                ChannelRoleOverride.channel_id == channel_id,
                ChannelRoleOverride.role_id == role_id,
            )
            .order_by(ChannelRoleOverride.permission)
        )
    ).all()
    return ([p for p, e in rows if e == "allow"], [p for p, e in rows if e == "deny"])


def _unusable_permission(permission: str):
    """Include visibility and current mutes in a manager's channel ceiling.

    A channel allow held by the actor does not widen the existing explicit server
    grant ceiling. Denies matter too: clearing or unassigning one can restore access.
    These predicates stay in one query rather than fetching rules or members in a loop.
    """
    allowed = and_(
        access_repository._permission_grant_exists(Membership.id, Server.id, permission),
        access_repository._channel_access_filter(permission),
    )
    if permission in {"send_messages", "speak"}:
        allowed = and_(allowed, ~access_repository._active_mute_exists())
    return ~allowed


async def has_undelegable_rules(
    session: AsyncSession,
    server_id: UUID,
    user_id: UUID,
    role_id: UUID,
) -> bool:
    """Find one role rule that a limited manager cannot safely delegate or remove.

    The same check protects assignment, default selection and deletion. Without it,
    a manager could delegate a channel allow absent from the role's ordinary grants,
    or remove a deny they could not edit directly. Owner/admin bypass is decided by
    the service before this read. The existing role and channel indexes bound scope.
    """
    conditions = or_(
        *(
            and_(ChannelRoleOverride.permission == permission, _unusable_permission(permission))
            for permission in CHANNEL_PERMISSIONS
        )
    )
    statement = (
        select(ChannelRoleOverride.permission)
        .select_from(ChannelRoleOverride)
        .join(
            Channel,
            and_(Channel.server_id == server_id, Channel.id == ChannelRoleOverride.channel_id),
        )
        .join(Server, Server.id == Channel.server_id)
        .join(Membership, and_(Membership.server_id == Server.id, Membership.user_id == user_id))
        .where(
            ChannelRoleOverride.server_id == server_id,
            ChannelRoleOverride.role_id == role_id,
            conditions,
        )
        .limit(1)
    )
    return (await session.scalar(statement)) is not None


async def has_undelegable_rules_for_roles(
    session: AsyncSession,
    server_id: UUID,
    user_id: UUID,
    role_ids: Collection[UUID],
) -> bool:
    """Check every hierarchy-affected role in one bounded delegation query."""
    if not role_ids:
        return False
    conditions = or_(
        *(
            and_(ChannelRoleOverride.permission == permission, _unusable_permission(permission))
            for permission in CHANNEL_PERMISSIONS
        )
    )
    statement = (
        select(ChannelRoleOverride.permission)
        .select_from(ChannelRoleOverride)
        .join(
            Channel,
            and_(Channel.server_id == server_id, Channel.id == ChannelRoleOverride.channel_id),
        )
        .join(Server, Server.id == Channel.server_id)
        .join(Membership, and_(Membership.server_id == Server.id, Membership.user_id == user_id))
        .where(
            ChannelRoleOverride.server_id == server_id,
            ChannelRoleOverride.role_id.in_(role_ids),
            conditions,
        )
        .limit(1)
    )
    return (await session.scalar(statement)) is not None


async def has_unusable_permissions(
    session: AsyncSession,
    server_id: UUID,
    user_id: UUID,
    channel_id: UUID,
    permissions: set[str],
) -> bool:
    """Check the old/new rule vocabulary against the manager's current channel access."""
    if not permissions:
        return False
    statement = (
        select(Membership.id)
        .join(Server, Server.id == Membership.server_id)
        .join(Channel, and_(Channel.server_id == Server.id, Channel.id == channel_id))
        .where(
            Server.id == server_id,
            Membership.user_id == user_id,
            or_(*(_unusable_permission(p) for p in sorted(permissions))),
        )
    )
    return (await session.scalar(statement)) is not None


async def replace_rules(
    session: AsyncSession,
    server: Server,
    channel: Channel,
    role_id: UUID,
    actor_id: UUID,
    allow: list[str],
    deny: list[str],
) -> None:
    """Stage one changed pair, both revisions and one ordinary outbox intent.

    The service has authorized and compared the edit revision under the server
    lock. Clearing deletes only the pair; its channel revision survives, preventing
    an old form from becoming current again. Flush or commit failure rolls back
    rules, counters and the notice together. Stable outbox identity survives retry.
    """
    await session.execute(
        delete(ChannelRoleOverride).where(
            ChannelRoleOverride.server_id == server.id,
            ChannelRoleOverride.channel_id == channel.id,
            ChannelRoleOverride.role_id == role_id,
        )
    )
    session.add_all(
        ChannelRoleOverride(
            server_id=server.id, channel_id=channel.id, role_id=role_id, permission=p, effect=effect
        )
        for effect, permissions in (("allow", allow), ("deny", deny))
        for p in permissions
    )
    channel.permissions_version += 1
    server.access_version += 1
    changed_at = datetime.now(UTC)
    session.add(
        CommunityOutbox(
            server_id=server.id,
            access_version=server.access_version,
            event_type="servers.permissions_changed.v1",
            payload={
                "server_id": str(server.id),
                "access_version": server.access_version,
                "actor_id": str(actor_id),
                "changed_at": changed_at.isoformat(),
            },
        )
    )
    await session.flush()
