"""Persist community state and resolve current authoritative access decisions."""

from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import UUID, uuid4

from sqlalchemy import and_, exists, func, or_, select, true, tuple_, update
from sqlalchemy import delete as sa_delete
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.community import ordering_repository
from app.modules.community.invitations import InvitationActor, InvitationDetails
from app.modules.community.models import (
    Category,
    Channel,
    ChannelDeletion,
    CommunityOutbox,
    Invitation,
    MemberMute,
    Membership,
    MembershipRole,
    Role,
    RolePermission,
    Server,
    ServerBan,
)
from app.modules.community.server_metrics_repository import stage_first_join, stage_membership_count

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


class _CategoryNotProvided:
    """Mark a channel update that intentionally leaves its category unchanged."""


_CATEGORY_NOT_PROVIDED = _CategoryNotProvided()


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
    """Return General first, then category groups and their persisted positions."""
    statement = (
        select(Channel)
        .outerjoin(
            Category,
            and_(Category.server_id == Channel.server_id, Category.id == Channel.category_id),
        )
        .where(Channel.server_id == server_id)
        .order_by(
            Channel.category_id.is_not(None),
            Category.position,
            Channel.position,
            Channel.id,
        )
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
        .where(
            Server.id == server_id,
            Server.suspended_at.is_(None),
            Server.deleted_at.is_(None),
            Membership.user_id == user_id,
        )
    )
    result = await session.execute(statement)
    return result.scalar_one_or_none()


async def lock_server_for_member(
    session: AsyncSession,
    user_id: UUID,
    server_id: UUID,
) -> Server | None:
    """Lock an active member-visible root before changing its child graph.

    Server deletion uses the same root lock. A mutation that wins first is included
    in the deletion cleanup; one that waits observes ``deleted_at`` and cannot add
    channels or categories after the terminal transaction commits.
    """
    statement = (
        select(Server)
        .join(Membership, Membership.server_id == Server.id)
        .where(
            Server.id == server_id,
            Server.suspended_at.is_(None),
            Server.deleted_at.is_(None),
            Membership.user_id == user_id,
        )
        .with_for_update(of=Server)
        .execution_options(populate_existing=True)
    )
    return (await session.execute(statement)).scalar_one_or_none()


async def find_navigation_membership(
    session: AsyncSession, user_id: UUID, server_id: UUID
) -> tuple[UUID, UUID, int, int] | None:
    """Read active membership and its server revision in one database statement.

    Navigation watches must survive an empty role union so restoration can be
    announced. This query deliberately grants no channel access and exposes no
    community metadata. The membership incarnation and independent access/settings
    revisions share a snapshot; neither revision authorizes metadata editing.
    Later delivery must recheck them rather than treating them as a lease.
    """
    statement = (
        select(Server.id, Membership.id, Server.access_version, Server.settings_version)
        .join(Membership, Membership.server_id == Server.id)
        .where(
            Server.id == server_id,
            Server.suspended_at.is_(None),
            Server.deleted_at.is_(None),
            Membership.user_id == user_id,
        )
    )
    row = (await session.execute(statement)).one_or_none()
    return tuple(row) if row is not None else None


async def find_list_cursor(
    session: AsyncSession,
    user_id: UUID,
    cursor: UUID,
) -> Membership | None:
    """Resolve a page position only when it still belongs to the requesting member."""
    result = await session.execute(
        select(Membership).where(Membership.id == cursor, Membership.user_id == user_id)
    )
    return result.scalar_one_or_none()


async def list_servers_for_member(
    session: AsyncSession,
    user_id: UUID,
    limit: int,
    cursor: Membership | None,
) -> list[tuple[Server, Membership]]:
    """Read one stable keyset page through current membership, never all servers.

    The existing ``(user_id, joined_at, id)`` index supports reverse traversal.
    A removed membership disappears on the next request; each page rechecks the
    caller's current rows rather than trusting a client-held server ID.
    """
    statement = (
        select(Server, Membership)
        .join(Membership, Membership.server_id == Server.id)
        .where(
            Server.suspended_at.is_(None),
            Server.deleted_at.is_(None),
            Membership.user_id == user_id,
        )
        .order_by(Membership.joined_at.desc(), Membership.id.desc())
        .limit(limit + 1)
    )
    if cursor is not None:
        statement = statement.where(
            tuple_(Membership.joined_at, Membership.id) < tuple_(cursor.joined_at, cursor.id)
        )
    result = await session.execute(statement)
    return list(result.tuples().all())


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
    return (await session.execute(statement)).scalar_one_or_none()


async def find_categories_by_server(
    session: AsyncSession,
    server_id: UUID,
) -> list[Category]:
    """Return one server's categories in persisted manual order."""
    statement = (
        select(Category)
        .where(Category.server_id == server_id)
        .order_by(Category.position, Category.id)
    )
    return list((await session.execute(statement)).scalars().all())


async def find_category_by_name(
    session: AsyncSession,
    server_id: UUID,
    name: str,
) -> Category | None:
    """Resolve one exact normalized display name only within its server."""
    result = await session.execute(
        select(Category).where(Category.server_id == server_id, Category.name == name)
    )
    return result.scalar_one_or_none()


async def create_category(
    session: AsyncSession,
    *,
    server_id: UUID,
    name: str,
) -> Category:
    """Append one category and advance order inside the caller-owned transaction.

    Production callers hold the active server lock before invoking this helper;
    that fence makes the maximum-position read and revision increment single-writer.
    """
    server = await session.get(Server, server_id)
    if server is None:
        raise ValueError("Cannot create a category for a missing server")
    position = await ordering_repository.next_category_position(session, server_id)
    category = Category(id=uuid4(), server_id=server_id, name=name, position=position)
    session.add(category)
    ordering_repository.advance_order_version(server)
    await session.flush()
    return category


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
    """Append a channel in its group and advance the locked server order."""
    server = await session.get(Server, server_id)
    if server is None:
        raise ValueError("Cannot create a channel for a missing server")
    position = await ordering_repository.next_channel_position(session, server_id, category_id)
    channel = Channel(
        id=uuid4(),
        server_id=server_id,
        category_id=category_id,
        name=name,
        kind=kind,
        topic=topic,
        position=position,
    )
    session.add(channel)
    ordering_repository.advance_order_version(server)
    await session.flush()
    return channel


async def update_channel(
    session: AsyncSession,
    *,
    server_id: UUID,
    channel_id: UUID,
    expected_version: int,
    name: str | None,
    topic: str | None,
    category_id: UUID | None | _CategoryNotProvided = _CATEGORY_NOT_PROVIDED,
) -> Channel | None:
    """Apply one locked metadata or placement update at the expected version.

    Category movement appends to the current destination tail, closes the source
    gap, and advances the server order revision. The server and channel locks make
    the version comparison and multi-row ordering change one transaction.
    """
    server = await ordering_repository.lock_active_server(session, server_id)
    if server is None:
        return None
    channel = await ordering_repository.find_channel_for_update(session, server_id, channel_id)
    if channel is None or channel.version != expected_version:
        return None
    category_was_provided = not isinstance(category_id, _CategoryNotProvided)
    destination_category_id = None if not category_was_provided else category_id
    return await ordering_repository.update_channel(
        session,
        server,
        channel,
        name=name,
        topic=topic,
        category_was_provided=category_was_provided,
        category_id=destination_category_id,
    )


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


_MEMBER_PERMISSIONS_REQUIRING_VISIBILITY = frozenset(
    {"send_messages", "connect_voice", "speak", "manage_messages", "add_reactions"}
)
_MEMBER_PERMISSIONS_RESTRICTED_WHILE_MUTED = frozenset({"send_messages", "speak"})


def can_server_permission(
    grants: set[str],
    permission: str,
    is_owner: bool,
    is_administrator: bool,
    *,
    muted: bool = False,
) -> bool:
    """Evaluate current server grant prerequisites shared by access reads.

    This deliberately excludes channel kind, resource scope, hierarchy, and
    operation guards. Visibility and mute rules are also consumed by the SQL
    access predicates below, keeping this presentation aligned with execution.
    """
    if muted and permission in _MEMBER_PERMISSIONS_RESTRICTED_WHILE_MUTED:
        return False
    if is_owner or is_administrator:
        return True
    return permission in grants and (
        permission not in _MEMBER_PERMISSIONS_REQUIRING_VISIBILITY or "view_channels" in grants
    )


def can_view_channels(grants: set[str], is_owner: bool, is_administrator: bool) -> bool:
    """Report the server grant prerequisite for visibility, not channel access."""
    return can_server_permission(grants, "view_channels", is_owner, is_administrator)


def can_send_messages(
    grants: set[str], is_owner: bool, is_administrator: bool, *, muted: bool
) -> bool:
    """Apply visibility and current-mute prerequisites for server message eligibility."""
    return can_server_permission(grants, "send_messages", is_owner, is_administrator, muted=muted)


def can_connect_voice(grants: set[str], is_owner: bool, is_administrator: bool) -> bool:
    """Apply the maintained visibility prerequisite for voice connection eligibility."""
    return can_server_permission(grants, "connect_voice", is_owner, is_administrator)


def can_speak(grants: set[str], is_owner: bool, is_administrator: bool, *, muted: bool) -> bool:
    """Apply visibility and current-mute prerequisites for server speak eligibility."""
    return can_server_permission(grants, "speak", is_owner, is_administrator, muted=muted)


def can_manage_messages(grants: set[str], is_owner: bool, is_administrator: bool) -> bool:
    """Apply the maintained visibility prerequisite for message moderation eligibility."""
    return can_server_permission(grants, "manage_messages", is_owner, is_administrator)


def _channel_access_filter(permission: str):
    """Build the owner-or-role authorization predicate for access queries.

    Ownership is checked through the server's current membership ID rather
    than the creator identity, so a completed transfer is reflected
    immediately. Other members must have current role grants; ``administrator``
    bypasses permission-specific grants. Ordinary members need visibility plus
    the requested send, voice-connect, speak, message-moderation, or reaction grant,
    possibly from different roles: knowing a hidden channel's ID must not authorize
    entry, moderation, or reactions. Neither moderation nor reactions requires the
    ability to send. Channel kind is a separate constraint, so even an owner cannot
    use a voice operation on text.
    Temporary mute state is deliberately applied outside this grant predicate so
    owner or administrator shortcuts cannot bypass the send/speak restriction.
    """
    owner = Membership.id == Server.owner_membership_id
    administrator = _permission_grant_exists(Membership.id, Server.id, "administrator")
    view_channels = _permission_grant_exists(Membership.id, Server.id, "view_channels")
    if permission in _MEMBER_PERMISSIONS_REQUIRING_VISIBILITY:
        requested_grant = _permission_grant_exists(Membership.id, Server.id, permission)
        return or_(owner, administrator, and_(view_channels, requested_grant))
    return or_(owner, administrator, view_channels)


def _active_mute_exists():
    """Correlate the current membership with an unrevoked, unexpired mute.

    PostgreSQL evaluates ``now()`` in the same statement as membership, grants,
    and channel kind. The exclusive comparison makes the restriction inactive at
    the exact deadline without a cleanup job or application-side cache.
    """

    return exists(
        select(MemberMute.id).where(
            MemberMute.server_id == Server.id,
            MemberMute.membership_id == Membership.id,
            MemberMute.revoked_at.is_(None),
            MemberMute.expires_at > func.clock_timestamp(),
        )
    )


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
    The internal-only voice_participation decision requires connect_voice and no
    active moderation mute, independently of the role speak grant. It is not a
    stored role permission. Returning no row for every missing or unauthorized
    case gives the service a
    single non-discoverable 404 response while the database reads membership,
    ownership, permission, channel kind, and access version together.
    """
    access_conditions = [
        Server.suspended_at.is_(None),
        Server.deleted_at.is_(None),
        _channel_access_filter(
            "connect_voice" if permission == "voice_participation" else permission
        ),
    ]
    if (
        permission in _MEMBER_PERMISSIONS_RESTRICTED_WHILE_MUTED
        or permission == "voice_participation"
    ):
        access_conditions.append(~_active_mute_exists())
    if server_id is not None:
        access_conditions.append(Server.id == server_id)
    if permission in ("send_messages", "manage_messages", "add_reactions"):
        access_conditions.append(Channel.kind == "text")
    elif permission in ("connect_voice", "speak", "voice_participation"):
        access_conditions.append(Channel.kind == "voice")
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
        .join(Channel, and_(Channel.server_id == Server.id, Channel.id == channel_id))
        .where(*access_conditions)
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
        .where(
            Server.id == server_id,
            Server.suspended_at.is_(None),
            Server.deleted_at.is_(None),
            _channel_access_filter("view_channels"),
        )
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
    """Stage a usable server bootstrap that the caller must commit as one unit.

    The root initially points forward to the owner membership and default role. Their
    deferred, server-scoped foreign keys permit that insertion order but validate the
    completed graph at commit. Membership snapshots share this transaction.
    Baseline permissions, the owner's assignment, and both
    default channels share the same transaction, so failure cannot expose a partially
    initialized community. ``flush`` populates generated values; it is not a commit.
    """
    server_id = uuid4()
    membership_id = uuid4()
    role_id = uuid4()
    joined_at = datetime.now(UTC)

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
        joined_at=joined_at,
    )
    session.add(membership)
    await stage_first_join(session, server_id, user_id, joined_at)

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
        position=0,
    )
    voice_channel = Channel(
        id=uuid4(),
        server_id=server_id,
        category_id=None,
        name=_DEFAULT_VOICE_CHANNEL_NAME,
        kind="voice",
        position=1,
    )
    session.add(text_channel)
    session.add(voice_channel)

    # 7. Project the owner's initial membership to Notifications. This intent is
    # committed with the server graph, so a successful bootstrap can never leave
    # unread state permanently unaware of its owner.
    session.add(
        CommunityOutbox(
            server_id=server_id,
            event_type="servers.membership_changed.v1",
            access_version=1,
            payload={
                "server_id": str(server_id),
                "user_id": str(user_id),
                "membership_id": str(membership_id),
                "present": True,
                "access_version": 1,
                "actor_id": str(user_id),
                "changed_at": membership.joined_at.isoformat(),
            },
        )
    )

    # Flush so generated server_defaults (created_at, etc.) are populated,
    # but leave the final commit to the caller.
    await session.flush()
    await stage_membership_count(session, server_id, created_at=server.created_at)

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

    The membership lookup binds the actor to its current server incarnation and
    compares that ID with ``owner_membership_id``. The grant query is distinct
    in PostgreSQL so repeated permissions across many assigned roles produce at
    most the fixed allowlist in Python; callers still apply their own current
    authority policy to this explicit union.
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
        .distinct()
        .order_by(RolePermission.permission)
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
    await ordering_repository.remove_channel_from_order(session, server, channel)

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
    server_id: UUID,
    source_event_id: UUID,
    service: str,
) -> ChannelDeletion:
    """Record only a receipt for this server's exact committed deletion event.

    The row lock serializes duplicate receipts. Correlating the source event and
    owner before setting either timestamp prevents a stale or unrelated broker
    message from falsely completing a deletion. The caller owns the transaction;
    a broker consumer must ACK only after it commits.
    """
    tombstone = await session.scalar(
        select(ChannelDeletion).where(ChannelDeletion.channel_id == channel_id).with_for_update()
    )
    source = await session.get(CommunityOutbox, source_event_id)
    if (
        tombstone is None
        or source is None
        or source.event_type != "servers.channel_deleted.v1"
        or source.server_id != server_id
        or tombstone.server_id != server_id
        or source.payload.get("channel_id") != str(channel_id)
        or service not in {"communications", "notifications"}
    ):
        raise ValueError("Acknowledgement does not match a committed deletion")

    now = datetime.now(UTC)
    if service == "communications" and tombstone.messages_purged_at is None:
        tombstone.messages_purged_at = now
    elif service == "notifications" and tombstone.notifications_purged_at is None:
        tombstone.notifications_purged_at = now

    await session.flush()
    return tombstone


class SqlAlchemyInvitationRepository:
    """Persist invitations within the request's single SQLAlchemy transaction.

    The service chooses policy and commit timing. This adapter owns SQL and row
    locks; request cleanup releases the session and rolls back any unfinished work.
    The server-first mutation order is shared with future joins, bans, membership,
    ownership, and role writes; those writers must cooperate for that fence to work.
    """

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def lock_server(self, server_id: UUID) -> bool:
        """Lock only an active server before an invitation-related operation.

        A suspended server intentionally looks unavailable to invitation flows.
        The server-first lock order still serializes a suspension with a redemption,
        so a committed suspension cannot race a newly admitted member.
        """
        return (
            await self._session.scalar(
                select(Server.id)
                .where(
                    Server.id == server_id,
                    Server.suspended_at.is_(None),
                    Server.deleted_at.is_(None),
                )
                .with_for_update()
            )
            is not None
        )

    async def find_by_token_hash(self, token_hash: bytes) -> InvitationDetails | None:
        """Find the owning server without locking; redemption rechecks after locking."""
        row = await self._session.scalar(
            select(Invitation).where(Invitation.token_hash == token_hash)
        )
        return _invitation_details(row) if row is not None else None

    async def active_ban_exists(self, server_id: UUID, user_id: UUID) -> bool:
        """Consult current moderation state only after the server mutation fence."""
        return (
            await self._session.scalar(
                select(ServerBan.id).where(
                    ServerBan.server_id == server_id,
                    ServerBan.user_id == user_id,
                    ServerBan.revoked_at.is_(None),
                )
            )
            is not None
        )

    async def find_membership(self, server_id: UUID, user_id: UUID) -> UUID | None:
        """Return the current incarnation after the ban check, if one exists."""
        return await self._session.scalar(
            select(Membership.id).where(
                Membership.server_id == server_id, Membership.user_id == user_id
            )
        )

    async def create_membership(self, server_id: UUID, user_id: UUID) -> UUID:
        """Stage a new membership with exactly the server's current default role.

        The caller holds the server lock, so a cooperating default-role change
        cannot interleave. Flush the membership before its composite-key role
        assignment. The daily membership snapshot shares this transaction; no row
        becomes authoritative until the caller commits.
        """
        default_role_id = await self._session.scalar(
            select(Server.default_role_id).where(Server.id == server_id)
        )
        assert default_role_id is not None
        membership = Membership(server_id=server_id, user_id=user_id)
        self._session.add(membership)
        await self._session.flush([membership])
        await stage_first_join(self._session, server_id, user_id, membership.joined_at)
        await stage_membership_count(self._session, server_id)
        self._session.add(
            MembershipRole(
                server_id=server_id,
                membership_id=membership.id,
                role_id=default_role_id,
                assigned_by_user_id=None,
            )
        )
        return membership.id

    async def consume_use(self, invitation_id: UUID) -> None:
        """Stage one use after the locked invitation passed the shared validity rule."""
        await self._session.execute(
            update(Invitation)
            .where(Invitation.id == invitation_id)
            .values(use_count=Invitation.use_count + 1)
        )

    async def record_join_event(
        self, server_id: UUID, user_id: UUID, membership_id: UUID, changed_at: datetime
    ) -> None:
        """Fence access and persist notification intent in the join transaction.

        The outbox ID stays stable across broker retries. Notifications can apply
        the versioned event later, while Servers' committed membership is already
        authoritative for synchronous access decisions.
        """
        version = (
            await self._session.execute(
                update(Server)
                .where(Server.id == server_id)
                .values(access_version=Server.access_version + 1)
                .returning(Server.access_version)
            )
        ).scalar_one()
        self._session.add(
            CommunityOutbox(
                server_id=server_id,
                event_type="servers.membership_changed.v1",
                access_version=version,
                payload={
                    "server_id": str(server_id),
                    "user_id": str(user_id),
                    "membership_id": str(membership_id),
                    "present": True,
                    "access_version": version,
                    "actor_id": str(user_id),
                    "changed_at": changed_at.isoformat(),
                },
            )
        )

    async def find_actor(self, server_id: UUID, user_id: UUID) -> InvitationActor | None:
        """Read current membership and role facts in one server-scoped statement.

        Ownership uses the current membership ID, not the server's creator. Role
        grants must be assigned to that same membership and server. No membership
        means no authority, even when the caller originally created an invitation.
        """
        result = await self._session.execute(
            select(
                (Membership.id == Server.owner_membership_id).label("is_owner"),
                _permission_grant_exists(Membership.id, Server.id, "administrator").label(
                    "is_administrator"
                ),
                _permission_grant_exists(Membership.id, Server.id, "create_invites").label(
                    "can_create_invites"
                ),
            )
            .select_from(Server)
            .join(Membership, Membership.server_id == Server.id)
            .where(
                Server.id == server_id,
                Server.suspended_at.is_(None),
                Server.deleted_at.is_(None),
                Membership.user_id == user_id,
            )
        )
        row = result.one_or_none()
        return InvitationActor(*row) if row is not None else None

    async def find_invitation(
        self,
        server_id: UUID,
        invitation_id: UUID,
        *,
        lock: bool = False,
    ) -> InvitationDetails | None:
        """Resolve only server-scoped metadata, including inactive cursor anchors.

        Mutation callers already hold the server lock before requesting the row
        lock. Reads retain inactive rows as stable page positions; inactivity does
        not grant permission, which the application independently checks.
        """
        statement = select(Invitation).where(
            Invitation.server_id == server_id,
            Invitation.id == invitation_id,
        )
        if lock:
            statement = statement.with_for_update()
        row = await self._session.scalar(statement)
        return _invitation_details(row) if row is not None else None

    async def insert(
        self,
        *,
        server_id: UUID,
        user_id: UUID,
        token_hash: bytes,
        created_at: datetime,
        expires_at: datetime | None,
        max_uses: int | None,
    ) -> InvitationDetails:
        """Stage a hash-only invitation; flush populates defaults but does not commit.

        The unique hash constraint is the final uniqueness fence. An insertion or
        commit failure returns no usable link and request cleanup rolls back.
        """
        invitation = Invitation(
            server_id=server_id,
            created_by_user_id=user_id,
            token_hash=token_hash,
            created_at=created_at,
            expires_at=expires_at,
            max_uses=max_uses,
        )
        self._session.add(invitation)
        await self._session.flush()
        return _invitation_details(invitation)

    async def list_active(
        self,
        *,
        server_id: UUID,
        creator_id: UUID | None,
        at: datetime,
        limit: int,
        after: InvitationDetails | None,
    ) -> list[InvitationDetails]:
        """Filter before limiting so inactive or other creators' rows cannot fill a page.

        This predicate implements InvitationDetails.is_active in SQL. The existing
        server/created_at/id index supports stable keyset traversal; authorization
        supplies the optional creator filter. Rows are bounded to one page plus a
        look-ahead item, and neither raw tokens nor hashes leave the adapter.
        """
        statement = select(Invitation).where(
            Invitation.server_id == server_id,
            Invitation.revoked_at.is_(None),
            or_(Invitation.expires_at.is_(None), Invitation.expires_at > at),
            or_(Invitation.max_uses.is_(None), Invitation.use_count < Invitation.max_uses),
        )
        if creator_id is not None:
            statement = statement.where(Invitation.created_by_user_id == creator_id)
        if after is not None:
            statement = statement.where(
                tuple_(Invitation.created_at, Invitation.id) > (after.created_at, after.id)
            )
        rows = await self._session.scalars(
            statement.order_by(Invitation.created_at, Invitation.id).limit(limit)
        )
        return [_invitation_details(row) for row in rows]

    async def revoke(self, invitation_id: UUID, revoked_at: datetime) -> None:
        """Set the first revocation timestamp while the caller holds both row locks."""
        await self._session.execute(
            update(Invitation)
            .where(Invitation.id == invitation_id, Invitation.revoked_at.is_(None))
            .values(revoked_at=revoked_at)
        )

    async def commit(self) -> None:
        """Finish the operation and release locks before its response becomes observable."""
        await self._session.commit()


def _invitation_details(invitation: Invitation) -> InvitationDetails:
    """Detach safe metadata and deliberately omit even the non-bearer lookup hash."""
    return InvitationDetails(
        id=invitation.id,
        server_id=invitation.server_id,
        created_by_user_id=invitation.created_by_user_id,
        created_at=invitation.created_at,
        expires_at=invitation.expires_at,
        max_uses=invitation.max_uses,
        use_count=invitation.use_count,
        revoked_at=invitation.revoked_at,
    )
