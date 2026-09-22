"""Persistence operations for server creation and bootstrap queries."""

from datetime import UTC, datetime
from uuid import UUID, uuid4

from sqlalchemy import delete as sa_delete
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.community.models import (
    Category,
    Channel,
    ChannelDeletion,
    CommunityOutbox,
    Membership,
    MembershipRole,
    Role,
    RolePermission,
    Server,
)

# Baseline permissions granted to every member via the default role.
_DEFAULT_ROLE_PERMISSIONS = (
    "view_channels",
    "send_messages",
    "connect_voice",
    "speak",
    "create_invites",
)

_DEFAULT_TEXT_CHANNEL_NAME = "general"
_DEFAULT_VOICE_CHANNEL_NAME = "general-voice"


class ServerBootstrapResult:
    """Return the complete object graph staged by one atomic server bootstrap.

    Keeping the root, owner membership, default role, and channels together lets the
    caller build a response only after one transaction has established every required
    invariant. It is a persistence result, not a second domain model or commit owner.
    """

    __slots__ = ("server", "membership", "role", "channels")

    def __init__(
        self,
        server: Server,
        membership: Membership,
        role: Role,
        channels: list[Channel],
    ) -> None:
        """Retain the staged rows without taking ownership of the transaction."""
        self.server = server
        self.membership = membership
        self.role = role
        self.channels = channels


async def find_server_by_creation_request(
    session: AsyncSession,
    user_id: UUID,
    request_id: UUID,
) -> Server | None:
    """Return an existing server created by the same user and request_id.

    Used for idempotency: if the client retries with the same ``request_id``,
    the service returns the previously created server rather than failing or
    creating a duplicate.
    """
    statement = select(Server).where(
        Server.created_by_user_id == user_id,
        Server.creation_request_id == request_id,
    )
    result = await session.execute(statement)
    return result.scalar_one_or_none()


async def find_channels_by_server(
    session: AsyncSession,
    server_id: UUID,
) -> list[Channel]:
    """Return all channels belonging to a server, ordered by creation time."""
    statement = (
        select(Channel)
        .where(Channel.server_id == server_id)
        .order_by(Channel.created_at, Channel.id)
    )
    result = await session.execute(statement)
    return list(result.scalars().all())


async def find_server_for_member(
    session: AsyncSession,
    user_id: UUID,
    server_id: UUID,
) -> Server | None:
    """Return a server only through its current membership authorization boundary.

    Joining by server and user prevents this query from becoming an unrestricted server
    lookup. The caller intentionally maps both a missing root and missing membership to
    the same response so navigation cannot be used to discover inaccessible servers.
    """
    statement = (
        select(Server)
        .join(Membership, Membership.server_id == Server.id)
        .where(Server.id == server_id, Membership.user_id == user_id)
    )
    result = await session.execute(statement)
    return result.scalar_one_or_none()


async def find_category_by_id(
    session: AsyncSession,
    server_id: UUID,
    category_id: UUID,
) -> Category | None:
    """Return a category belonging to a server, or None if not found."""
    statement = select(Category).where(
        Category.id == category_id,
        Category.server_id == server_id,
    )
    result = await session.execute(statement)
    return result.scalar_one_or_none()


async def find_channel_by_name(
    session: AsyncSession,
    server_id: UUID,
    category_id: UUID | None,
    name: str,
) -> Channel | None:
    """Return a channel matching the server, category, and normalized name.

    In PostgreSQL, channel names are scoped by (server_id, category_id),
    treating NULL categories as equal to each other (nulls not distinct).
    """
    conditions = [
        Channel.server_id == server_id,
        Channel.name == name,
    ]
    if category_id is None:
        conditions.append(Channel.category_id.is_(None))
    else:
        conditions.append(Channel.category_id == category_id)

    statement = select(Channel).where(*conditions)
    result = await session.execute(statement)
    return result.scalar_one_or_none()


async def create_channel(
    session: AsyncSession,
    *,
    server_id: UUID,
    category_id: UUID | None,
    name: str,
    kind: str,
    topic: str = "",
) -> Channel:
    """Create and persist a new channel within the caller's transaction."""
    channel = Channel(
        id=uuid4(),
        server_id=server_id,
        category_id=category_id,
        name=name,
        kind=kind,
        topic=topic,
    )
    session.add(channel)
    await session.flush()
    return channel


async def create_server_atomically(
    session: AsyncSession,
    *,
    name: str,
    icon_url: str | None,
    user_id: UUID,
    request_id: UUID,
) -> ServerBootstrapResult:
    """Stage a usable server bootstrap that the caller must commit as one unit.

    The root initially points forward to the owner membership and default role. Their
    deferred, server-scoped foreign keys permit that insertion order but validate the
    completed graph at commit. Baseline permissions, the owner's assignment, and both
    default channels share the same transaction, so failure cannot expose a partially
    initialized community. ``flush`` populates generated values; it is not a commit.
    """
    server_id = uuid4()
    membership_id = uuid4()
    role_id = uuid4()

    # 1. Server — deferred FKs allow forward references.
    server = Server(
        id=server_id,
        name=name,
        icon_url=icon_url,
        created_by_user_id=user_id,
        creation_request_id=request_id,
        owner_membership_id=membership_id,
        default_role_id=role_id,
    )
    session.add(server)

    # Insert the parent row before its dependants. Its owner/default-role
    # references are deferred until commit, which is what allows the remaining
    # bootstrap rows to satisfy the circular ownership graph atomically.
    await session.flush([server])

    # 2. Owner membership.
    membership = Membership(
        id=membership_id,
        server_id=server_id,
        user_id=user_id,
    )
    session.add(membership)

    # 3. Default role at hierarchy position 0 (lowest).
    role = Role(
        id=role_id,
        server_id=server_id,
        name="Member",
        hierarchy_position=0,
    )
    session.add(role)

    # Materialize the parent membership and role before their permission and
    # assignment rows, because these models intentionally have no ORM
    # relationships that would otherwise communicate the dependency order.
    await session.flush([membership, role])

    # 4. Baseline permissions for the default role.
    for permission in _DEFAULT_ROLE_PERMISSIONS:
        session.add(RolePermission(role_id=role_id, permission=permission))

    # 5. Grant the default role to the owner.
    session.add(
        MembershipRole(
            server_id=server_id,
            membership_id=membership_id,
            role_id=role_id,
            assigned_by_user_id=None,
        )
    )

    # 6. Default text and voice channels (no category).
    text_channel = Channel(
        id=uuid4(),
        server_id=server_id,
        category_id=None,
        name=_DEFAULT_TEXT_CHANNEL_NAME,
        kind="text",
    )
    voice_channel = Channel(
        id=uuid4(),
        server_id=server_id,
        category_id=None,
        name=_DEFAULT_VOICE_CHANNEL_NAME,
        kind="voice",
    )
    session.add(text_channel)
    session.add(voice_channel)

    # Flush so generated server_defaults (created_at, etc.) are populated,
    # but leave the final commit to the caller.
    await session.flush()

    return ServerBootstrapResult(
        server=server,
        membership=membership,
        role=role,
        channels=[text_channel, voice_channel],
    )


async def find_channel_by_id(
    session: AsyncSession,
    server_id: UUID,
    channel_id: UUID,
) -> Channel | None:
    """Return a channel belonging to a server, or None if not found."""
    statement = select(Channel).where(
        Channel.id == channel_id,
        Channel.server_id == server_id,
    )
    result = await session.execute(statement)
    return result.scalar_one_or_none()


async def get_effective_permissions(
    session: AsyncSession,
    server_id: UUID,
    user_id: UUID,
) -> tuple[bool, set[str]]:
    """Return ownership status and the union of granted permissions for a member.

    Joins membership, assigned roles, and role permissions to compute the
    effective permission set.  Also checks whether the member holds the
    server's owner membership.
    """
    # 1. Find the member's membership and check ownership.
    membership_stmt = (
        select(Membership.id, Server.owner_membership_id)
        .join(Server, Server.id == Membership.server_id)
        .where(Membership.server_id == server_id, Membership.user_id == user_id)
    )
    membership_row = (await session.execute(membership_stmt)).one_or_none()
    if membership_row is None:
        return False, set()

    membership_id, owner_membership_id = membership_row
    is_owner = membership_id == owner_membership_id

    # 2. Collect all permissions from assigned roles.
    perm_stmt = (
        select(RolePermission.permission)
        .join(MembershipRole, MembershipRole.role_id == RolePermission.role_id)
        .where(
            MembershipRole.membership_id == membership_id,
            MembershipRole.server_id == server_id,
        )
    )
    perm_rows = await session.execute(perm_stmt)
    permissions = {row[0] for row in perm_rows}

    return is_owner, permissions


async def delete_channel_with_tombstone(
    session: AsyncSession,
    *,
    channel: Channel,
    server: Server,
    user_id: UUID,
) -> ChannelDeletion:
    """Fence a channel and enqueue its deletion event atomically.

    Within the caller's transaction this function:
    1. Increments the server's ``access_version``.
    2. Deletes the channel row (immediate fence).
    3. Inserts a ``ChannelDeletion`` tombstone.
    4. Inserts a ``CommunityOutbox`` event for downstream consumers.
    """
    # 1. Bump access version.
    new_version_stmt = (
        update(Server)
        .where(Server.id == server.id)
        .values(access_version=Server.access_version + 1)
        .returning(Server.access_version)
    )
    new_version = (await session.execute(new_version_stmt)).scalar_one()

    # 2. Delete the channel row.
    await session.execute(sa_delete(Channel).where(Channel.id == channel.id))

    # 3. Insert the deletion tombstone.
    now = datetime.now(UTC)
    tombstone = ChannelDeletion(
        channel_id=channel.id,
        server_id=server.id,
        requested_by_user_id=user_id,
        access_version=new_version,
        requested_at=now,
    )
    session.add(tombstone)

    # 4. Enqueue the outbox event.
    event_id = uuid4()
    outbox_entry = CommunityOutbox(
        id=event_id,
        server_id=server.id,
        event_type="servers.channel_deleted.v1",
        access_version=new_version,
        payload={
            "channel_id": str(channel.id),
            "server_id": str(server.id),
            "channel_name": channel.name,
            "channel_kind": channel.kind,
            "access_version": new_version,
            "requested_by_user_id": str(user_id),
            "requested_at": now.isoformat(),
        },
    )
    session.add(outbox_entry)

    await session.flush()
    return tombstone


async def find_channel_deletion(
    session: AsyncSession,
    channel_id: UUID,
) -> ChannelDeletion | None:
    """Return the deletion tombstone for a channel, or None."""
    statement = select(ChannelDeletion).where(
        ChannelDeletion.channel_id == channel_id,
    )
    result = await session.execute(statement)
    return result.scalar_one_or_none()


async def record_purge_acknowledgement(
    session: AsyncSession,
    channel_id: UUID,
    service: str,
) -> ChannelDeletion | None:
    """Record a purge acknowledgement from Communications or Notifications.

    Idempotent: if the acknowledgement timestamp is already set, the existing
    value is preserved.  Returns the updated tombstone, or ``None`` when no
    tombstone exists for the given channel.
    """
    tombstone = await find_channel_deletion(session, channel_id)
    if tombstone is None:
        return None

    now = datetime.now(UTC)
    if service == "communications" and tombstone.messages_purged_at is None:
        tombstone.messages_purged_at = now
    elif service == "notifications" and tombstone.notifications_purged_at is None:
        tombstone.notifications_purged_at = now

    await session.flush()
    return tombstone
