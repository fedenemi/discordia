"""Persistence operations for server creation and current access decisions."""

from dataclasses import dataclass
from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import and_, exists, or_, select, true
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.community.models import (
    Channel,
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
_DEFAULT_VOICE_CHANNEL_NAME = "general"


class ServerBootstrapResult:
    """Hold the objects created during an atomic server bootstrap."""

    __slots__ = ("server", "membership", "role", "channels")

    def __init__(
        self,
        server: Server,
        membership: Membership,
        role: Role,
        channels: list[Channel],
    ) -> None:
        self.server = server
        self.membership = membership
        self.role = role
        self.channels = channels


@dataclass(frozen=True, slots=True)
class InternalChannelAccessResult:
    """Identity and channel facts returned by one access decision statement."""

    server_id: UUID
    membership_id: UUID
    access_version: int
    text_channel: bool


@dataclass(frozen=True, slots=True)
class VisibleTextChannelsResult:
    """Identity and ordered text-channel rows returned by one visibility statement."""

    server_id: UUID
    membership_id: UUID
    access_version: int
    channels: list[tuple[UUID, datetime]]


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
    """Return a server only when the user currently belongs to it."""
    statement = (
        select(Server)
        .join(Membership, Membership.server_id == Server.id)
        .where(Server.id == server_id, Membership.user_id == user_id)
    )
    result = await session.execute(statement)
    return result.scalar_one_or_none()


def _permission_grant_exists(membership_id, server_id, permission: str):
    """Build an existence check for one current membership role grant."""

    return exists(
        select(1)
        .select_from(MembershipRole)
        .join(RolePermission, RolePermission.role_id == MembershipRole.role_id)
        .where(
            MembershipRole.membership_id == membership_id,
            MembershipRole.server_id == server_id,
            RolePermission.permission == permission,
        )
    )


def _channel_access_filter(permission: str):
    """Build the owner-or-role authorization predicate for access queries.

    Ownership is checked through the server's current membership ID rather
    than the creator identity, so a completed transfer is reflected
    immediately. Other members must have current role grants; ``administrator``
    bypasses permission-specific grants, while sending still requires both
    visibility and send authority in the ordinary role path.
    """

    owner = Membership.id == Server.owner_membership_id
    administrator = _permission_grant_exists(Membership.id, Server.id, "administrator")
    view_channels = _permission_grant_exists(Membership.id, Server.id, "view_channels")
    if permission == "send_messages":
        send_messages = _permission_grant_exists(Membership.id, Server.id, "send_messages")
        return or_(owner, administrator, and_(view_channels, send_messages))
    return or_(owner, administrator, view_channels)


async def find_internal_channel_access(
    session: AsyncSession,
    *,
    user_id: UUID,
    server_id: UUID | None,
    channel_id: UUID,
    permission: str,
) -> InternalChannelAccessResult | None:
    """Evaluate one current channel decision with one consistent SQL statement.

    The channel join derives the server scope from the requested channel. When
    a caller supplies a server ID, the same join also enforces that it matches
    the channel's owning server. Role grants are correlated existence checks,
    so duplicate role rows cannot duplicate the decision.
    Returning no row for every missing or unauthorized case gives the service a
    single non-discoverable 404 response while the database reads membership,
    ownership, permission, channel kind, and access version together.
    """

    access_conditions = [_channel_access_filter(permission)]
    if server_id is not None:
        access_conditions.append(Server.id == server_id)
    if permission == "send_messages":
        access_conditions.append(Channel.kind == "text")

    statement = (
        select(
            Server.id.label("server_id"),
            Membership.id.label("membership_id"),
            Server.access_version.label("access_version"),
            Channel.kind.label("channel_kind"),
        )
        .join(
            Membership,
            and_(Membership.server_id == Server.id, Membership.user_id == user_id),
        )
        .join(
            Channel,
            and_(Channel.server_id == Server.id, Channel.id == channel_id),
        )
        .where(
            *access_conditions,
        )
    )
    result = await session.execute(statement)
    row = result.one_or_none()
    if row is None:
        return None

    return InternalChannelAccessResult(
        server_id=row.server_id,
        membership_id=row.membership_id,
        access_version=row.access_version,
        text_channel=row.channel_kind == "text",
    )


async def find_visible_text_channels(
    session: AsyncSession,
    *,
    user_id: UUID,
    server_id: UUID,
    limit: int,
    cursor_created_at: datetime | None,
    cursor_channel_id: UUID | None,
) -> VisibleTextChannelsResult | None:
    """Read current member identity and a bounded text-channel page together.

    The outer join preserves an authorized identity row when a page is empty;
    keyset ordering is `(created_at, id)`, with one extra row used to detect a
    continuation without a count query.
    """

    cursor_position = true()
    if cursor_created_at is not None and cursor_channel_id is not None:
        cursor_position = or_(
            Channel.created_at > cursor_created_at,
            and_(
                Channel.created_at == cursor_created_at,
                Channel.id > cursor_channel_id,
            ),
        )

    statement = (
        select(
            Server.id.label("server_id"),
            Membership.id.label("membership_id"),
            Server.access_version.label("access_version"),
            Channel.id.label("channel_id"),
            Channel.created_at.label("channel_created_at"),
        )
        .join(
            Membership,
            and_(Membership.server_id == Server.id, Membership.user_id == user_id),
        )
        .outerjoin(
            Channel,
            and_(Channel.server_id == Server.id, Channel.kind == "text", cursor_position),
        )
        .where(Server.id == server_id, _channel_access_filter("view_channels"))
        .order_by(Channel.created_at.asc().nulls_last(), Channel.id.asc().nulls_last())
        .limit(limit + 1)
    )
    result = await session.execute(statement)
    rows = result.all()
    if not rows:
        return None

    channels = [
        (row.channel_id, row.channel_created_at) for row in rows if row.channel_id is not None
    ]
    return VisibleTextChannelsResult(
        server_id=rows[0].server_id,
        membership_id=rows[0].membership_id,
        access_version=rows[0].access_version,
        channels=channels,
    )


async def create_server_atomically(
    session: AsyncSession,
    *,
    name: str,
    icon_url: str | None,
    user_id: UUID,
    request_id: UUID,
) -> ServerBootstrapResult:
    """Create a server with its owner membership, default role, and channels.

    All rows are inserted within the caller's transaction.  The server uses
    deferred foreign keys for ``owner_membership_id`` and ``default_role_id``,
    so they point to rows inserted in the same transaction and are validated
    at commit time.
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
