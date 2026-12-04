"""Read current channel authority from role grants and channel exceptions.

These SQL predicates are shared by navigation, direct decisions and bounded
visibility pages. Rules stay in the owning Servers database, with explicit deny
or allow resolved by assigned-role hierarchy. A statement result is a snapshot, never a lease
against a later save; mute and channel-kind checks remain independent of grants.
"""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from uuid import UUID

from sqlalchemy import and_, case, exists, false, func, or_, select, true
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.modules.community.channel_mention_schemas import ChannelMentionRecipient
from app.modules.community.models import (
    Category,
    Channel,
    ChannelRoleOverride,
    MemberMute,
    Membership,
    MembershipRole,
    Role,
    RolePermission,
    Server,
)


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


@dataclass(frozen=True, slots=True)
class NavigationSendAccess:
    """Channels the member may write in now, plus the mute that explains a denial.

    ``mute_expires_at`` is the instant the mute fence lifts, or ``None`` when no
    mute applies. Both facts come from one statement and are a snapshot: natural
    expiry changes them without any write, so they are never a lease.
    """

    sendable_channel_ids: frozenset[UUID]
    mute_expires_at: datetime | None


@dataclass(frozen=True, slots=True)
class ChannelMentionAuthorAccessResult:
    """Author identity and evaluated authority for mention resolution."""

    server_id: UUID
    membership_id: UUID
    can_mention_everyone: bool


def _permission_grant_exists(membership_id, server_id, permission: str):
    """Correlate one current membership's grant even through nested channel queries.

    Explicit correlation matters for the visibility-page admission subquery:
    automatic correlation only reaches the immediate parent and could otherwise
    turn a member-specific grant into an existence check over every membership.
    """
    return exists(
        select(1)
        .select_from(MembershipRole)
        .join(RolePermission, RolePermission.role_id == MembershipRole.role_id)
        .where(
            MembershipRole.membership_id == membership_id,
            MembershipRole.server_id == server_id,
            RolePermission.permission == permission,
        )
        .correlate(Membership, Server)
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


def _strongest_channel_override_effect(permission: str):
    """Return the first explicit assigned-role decision in hierarchy order.

    A smaller positive position is stronger. The immutable position-zero base
    role is evaluated last, and roles without this permission's explicit rule
    inherit so the next lower decision can win. The scalar subquery is correlated
    to the current membership, server, and channel used by each access statement.
    """
    rule = aliased(ChannelRoleOverride)
    assignment = aliased(MembershipRole)
    role = aliased(Role)
    return (
        select(rule.effect)
        .select_from(assignment)
        .join(
            rule, and_(rule.server_id == assignment.server_id, rule.role_id == assignment.role_id)
        )
        .join(role, and_(role.server_id == assignment.server_id, role.id == assignment.role_id))
        .where(
            assignment.membership_id == Membership.id,
            assignment.server_id == Server.id,
            rule.channel_id == Channel.id,
            rule.permission == permission,
        )
        .order_by(
            case((role.hierarchy_position == 0, 1), else_=0),
            role.hierarchy_position,
            role.id,
        )
        .limit(1)
        .correlate(Membership, Server, Channel)
        .scalar_subquery()
    )


def channel_grant_exists(permission: str):
    """Use the strongest explicit channel decision, then the server grant union.

    An explicit allow or deny on the strongest assigned role mentioning this
    permission wins. Roles without a rule inherit to the next lower explicit
    decision. Only when no assigned role decides does the ordinary server-level
    grant union apply. Owner/admin and mute handling remain outside this helper.
    """
    effect = _strongest_channel_override_effect(permission)
    return case(
        (effect == "allow", true()),
        (effect == "deny", false()),
        else_=_permission_grant_exists(Membership.id, Server.id, permission),
    )


def _channel_access_filter(permission: str):
    """Build the owner-or-role authorization predicate for access queries.

    Ownership is checked through the server's current membership ID rather
    than the creator identity, so a completed transfer is reflected
    immediately. Other members use current role grants and channel exceptions; ``administrator``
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
    view_channels = channel_grant_exists("view_channels")
    if permission in _MEMBER_PERMISSIONS_REQUIRING_VISIBILITY:
        requested_grant = channel_grant_exists(permission)
        return or_(owner, administrator, and_(view_channels, requested_grant))
    return or_(owner, administrator, view_channels)


def _active_mute_conditions():
    """Select the current membership's unrevoked, unexpired mute rows.

    PostgreSQL evaluates the clock in the same statement as membership, grants,
    and channel kind. The exclusive comparison makes the restriction inactive at
    the exact deadline without a cleanup job or application-side cache. The mute
    fence and the deadline shown to the muted member both use these conditions,
    so the reported deadline is the instant the fence actually lifts.
    """
    return (
        MemberMute.server_id == Server.id,
        MemberMute.membership_id == Membership.id,
        MemberMute.revoked_at.is_(None),
        MemberMute.expires_at > func.clock_timestamp(),
    )


def _active_mute_exists():
    """Correlate the current membership with an unrevoked, unexpired mute."""
    return exists(select(MemberMute.id).where(*_active_mute_conditions()))


def _active_mute_expiry():
    """Return when the current membership's mute fence lifts, or SQL null.

    The service keeps one effective mute per membership; ``max`` still names the
    last deadline if rows ever overlapped, which is when ``_active_mute_exists``
    stops denying.
    """
    return (
        select(func.max(MemberMute.expires_at))
        .where(*_active_mute_conditions())
        .correlate(Membership, Server)
        .scalar_subquery()
    )


def _channel_operation_conditions(permission: str) -> list:
    """Return the grant, mute and channel-kind predicates of one channel operation.

    This list is the single definition of "may this member do this in this
    channel". The internal decision Communications enforces and the navigation
    hint clients display both build their statement from it, so a rule change
    cannot make the hint disagree with the enforced answer. Owner/admin bypass
    affects grants only, and voice_participation uses connect_voice plus the
    current mute fence. Callers add membership and the active-server conditions.
    """
    conditions = [
        _channel_access_filter(
            "connect_voice" if permission == "voice_participation" else permission
        )
    ]
    if (
        permission in _MEMBER_PERMISSIONS_RESTRICTED_WHILE_MUTED
        or permission == "voice_participation"
    ):
        conditions.append(~_active_mute_exists())
    if permission in ("send_messages", "manage_messages", "add_reactions"):
        conditions.append(Channel.kind == "text")
    elif permission in ("connect_voice", "speak", "voice_participation"):
        conditions.append(Channel.kind == "voice")
    return conditions


def _channel_access_statement(
    user_id: UUID, server_id: UUID | None, channel_id: UUID, permission: str
):
    """Build one snapshot of membership, kind, mute, grants and access revision."""
    access_conditions = [
        Server.suspended_at.is_(None),
        Server.deleted_at.is_(None),
        *_channel_operation_conditions(permission),
    ]
    if server_id is not None:
        access_conditions.append(Server.id == server_id)
    return (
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


async def find_internal_channel_access(
    session: AsyncSession,
    *,
    user_id: UUID,
    server_id: UUID | None,
    channel_id: UUID,
    permission: str,
) -> InternalChannelAccessResult | None:
    """Read a current authoritative decision in one statement, or a safe denial.

    A supplied server ID is a constraint; otherwise the channel derives it. The
    returned membership and access version describe this query, never a lease.
    """
    statement = _channel_access_statement(user_id, server_id, channel_id, permission)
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


def _may_read_visibility_page():
    """Preserve the v1 page gate while allowing genuinely channel-only visibility.

    A current member without any view grant still receives the existing safe
    denial. Once admitted, an empty page is valid, including after cursor movement
    or channel-specific denies. The existence check is independent of that cursor.
    """
    visible_channel = exists(
        select(Channel.id)
        .where(
            Channel.server_id == Server.id,
            Channel.kind == "text",
            _channel_access_filter("view_channels"),
        )
        .correlate(Membership, Server)
    )
    return or_(
        Membership.id == Server.owner_membership_id,
        _permission_grant_exists(Membership.id, Server.id, "administrator"),
        _permission_grant_exists(Membership.id, Server.id, "view_channels"),
        visible_channel,
    )


def _visible_text_page_statement(user_id, server_id, limit, cursor_created_at, cursor_channel_id):
    """Filter before paging while preserving a current member's empty scope row.

    The outer join keeps pagination and membership meaningful when every channel
    is denied. A channel allow can restore one row without a server-wide view grant.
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

    return (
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
            and_(
                Channel.server_id == Server.id,
                Channel.kind == "text",
                cursor_position,
                _channel_access_filter("view_channels"),
            ),
        )
        .where(
            Server.id == server_id,
            Server.suspended_at.is_(None),
            Server.deleted_at.is_(None),
            _may_read_visibility_page(),
        )
        .order_by(Channel.created_at.asc().nulls_last(), Channel.id.asc().nulls_last())
        .limit(limit + 1)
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
    """Return one bounded visibility page and its current membership/version snapshot."""
    statement = _visible_text_page_statement(
        user_id, server_id, limit, cursor_created_at, cursor_channel_id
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


async def find_visible_navigation_channels(
    session: AsyncSession,
    user_id: UUID,
    server_id: UUID,
) -> list[Channel]:
    """Filter navigation in SQL using the same current channel visibility rule.

    This query also permits a channel allow to restore visibility when the member
    has no server-wide view grant. Filtering before materialization avoids exposing
    a denied channel's metadata or issuing a separate decision per channel.
    """
    statement = (
        select(Channel)
        .join(Server, Server.id == Channel.server_id)
        .join(Membership, and_(Membership.server_id == Server.id, Membership.user_id == user_id))
        .outerjoin(Category, Category.id == Channel.category_id)
        .where(
            Server.id == server_id,
            Server.suspended_at.is_(None),
            Server.deleted_at.is_(None),
            _channel_access_filter("view_channels"),
        )
        .order_by(Category.position.asc().nulls_first(), Channel.position, Channel.id)
    )
    return list((await session.scalars(statement)).all())


async def find_navigation_send_access(
    session: AsyncSession,
    user_id: UUID,
    server_id: UUID,
) -> NavigationSendAccess:
    """Evaluate the send decision for every channel of one member in one statement.

    A channel is returned exactly when ``find_internal_channel_access`` would
    allow ``send_messages`` for it at the same instant: both join the active
    server to the current membership and apply ``_channel_operation_conditions``.
    The outer join keeps one row for a member who can write nowhere, which is
    the muted case, so the deadline is still reported. The cost is one query for
    the whole navigation response, never one per channel.
    """
    statement = (
        select(
            Channel.id.label("channel_id"),
            _active_mute_expiry().label("mute_expires_at"),
        )
        .select_from(Server)
        .join(Membership, and_(Membership.server_id == Server.id, Membership.user_id == user_id))
        .outerjoin(
            Channel,
            and_(Channel.server_id == Server.id, *_channel_operation_conditions("send_messages")),
        )
        .where(
            Server.id == server_id,
            Server.suspended_at.is_(None),
            Server.deleted_at.is_(None),
        )
    )
    rows = (await session.execute(statement)).all()
    return NavigationSendAccess(
        sendable_channel_ids=frozenset(
            row.channel_id for row in rows if row.channel_id is not None
        ),
        mute_expires_at=rows[0].mute_expires_at if rows else None,
    )


async def find_channel_mention_author_access(
    session: AsyncSession,
    *,
    user_id: UUID,
    server_id: UUID,
    channel_id: UUID,
) -> ChannelMentionAuthorAccessResult | None:
    """Read author sending permission and mass mention authority in one statement.

    Author sending authorization requires an active server, text channel kind,
    current server membership, effective send_messages authority (with owner/admin
    bypass and channel role overrides), and absence of an active mute. If any of
    these conditions is violated, this function returns None so transport responds
    with the standard 404 {"allowed": false}.

    Mass mention authority (can_mention_everyone) evaluates whether the author is
    the server owner, holds the administrator role grant, or holds the explicit
    mention_everyone role grant on the server.
    """
    statement = (
        select(
            Server.id.label("server_id"),
            Membership.id.label("membership_id"),
            (Membership.id == Server.owner_membership_id).label("is_owner"),
            _permission_grant_exists(Membership.id, Server.id, "administrator").label("is_admin"),
            _permission_grant_exists(Membership.id, Server.id, "mention_everyone").label(
                "has_mention_everyone"
            ),
        )
        .join(
            Membership,
            and_(Membership.server_id == Server.id, Membership.user_id == user_id),
        )
        .join(Channel, and_(Channel.server_id == Server.id, Channel.id == channel_id))
        .where(
            Server.id == server_id,
            Server.suspended_at.is_(None),
            Server.deleted_at.is_(None),
            Channel.kind == "text",
            _channel_access_filter("send_messages"),
            ~_active_mute_exists(),
        )
    )
    result = await session.execute(statement)
    row = result.one_or_none()
    if row is None:
        return None
    can_mention_everyone = bool(row.is_owner or row.is_admin or row.has_mention_everyone)
    return ChannelMentionAuthorAccessResult(
        server_id=row.server_id,
        membership_id=row.membership_id,
        can_mention_everyone=can_mention_everyone,
    )


async def find_visible_member_user_ids(
    session: AsyncSession,
    *,
    server_id: UUID,
    channel_id: UUID,
    user_ids: Sequence[UUID],
) -> set[UUID]:
    """Find which of the requested user IDs are current members with channel visibility.

    Visibility requires that the member is the server owner, holds the administrator
    grant, or holds an effective view_channels grant in the channel considering
    channel role overrides. Note that an active mute does not restrict visibility.
    """
    if not user_ids:
        return set()
    statement = (
        select(Membership.user_id)
        .join(Server, Server.id == Membership.server_id)
        .join(Channel, and_(Channel.server_id == Server.id, Channel.id == channel_id))
        .where(
            Server.id == server_id,
            Server.suspended_at.is_(None),
            Server.deleted_at.is_(None),
            Channel.kind == "text",
            Membership.user_id.in_(user_ids),
            _channel_access_filter("view_channels"),
        )
    )
    result = await session.execute(statement)
    return set(result.scalars().all())


async def find_live_audience_user_ids(
    session: AsyncSession,
    *,
    server_id: UUID,
    user_ids: Sequence[UUID],
    permission: str | None = None,
    channel_id: UUID | None = None,
) -> set[UUID]:
    """Select which candidate users may receive one live event right now.

    Communications asks this at delivery time for the members it has connected,
    so a payload reaches only users who could read the same data over HTTP at
    this instant. Exactly one selector applies: a server permission (owner and
    administrator included, as on the guarded read) or visibility of one channel
    of any kind, honouring channel role overrides. Suspended and deleted servers
    select nobody. The result is one statement snapshot, not a lease: a grant
    revoked afterwards is corrected by that revocation's own events.
    """
    if not user_ids or (permission is None) == (channel_id is None):
        return set()
    statement = (
        select(Membership.user_id)
        .join(Server, Server.id == Membership.server_id)
        .where(
            Server.id == server_id,
            Server.suspended_at.is_(None),
            Server.deleted_at.is_(None),
            Membership.user_id.in_(user_ids),
        )
    )
    if channel_id is not None:
        statement = statement.join(
            Channel, and_(Channel.server_id == Server.id, Channel.id == channel_id)
        ).where(_channel_access_filter("view_channels"))
    else:
        statement = statement.where(
            or_(
                Membership.id == Server.owner_membership_id,
                _permission_grant_exists(Membership.id, Server.id, "administrator"),
                _permission_grant_exists(Membership.id, Server.id, permission),
            )
        )
    result = await session.execute(statement)
    return set(result.scalars().all())


async def find_server_role_ids(
    session: AsyncSession,
    *,
    server_id: UUID,
    role_ids: Sequence[UUID],
) -> set[UUID]:
    """Return the subset of requested role IDs that belong to the server."""
    if not role_ids:
        return set()
    statement = select(Role.id).where(Role.server_id == server_id, Role.id.in_(role_ids))
    result = await session.execute(statement)
    return set(result.scalars().all())


async def find_role_mention_candidate_user_ids(
    session: AsyncSession,
    *,
    server_id: UUID,
    channel_id: UUID,
    role_ids: Sequence[UUID],
    limit_per_role: int = 1001,
) -> dict[UUID, list[UUID]]:
    """Expand role targets to at most limit_per_role candidates per role in one statement.

    Uses a lateral join to bound PostgreSQL candidate expansion to 1,001 rows
    per role. If a role has >= 1,001 members with channel visibility, the caller
    can detect the excess immediately without loading the entire audience.
    """
    if not role_ids:
        return {}
    role_alias = aliased(Role)
    candidates_subq = (
        select(Membership.user_id.label("user_id"))
        .join(
            MembershipRole,
            and_(
                MembershipRole.membership_id == Membership.id,
                MembershipRole.server_id == Membership.server_id,
            ),
        )
        .join(Server, Server.id == Membership.server_id)
        .join(Channel, and_(Channel.server_id == Server.id, Channel.id == channel_id))
        .where(
            Server.id == server_id,
            Server.suspended_at.is_(None),
            Server.deleted_at.is_(None),
            Channel.kind == "text",
            MembershipRole.role_id == role_alias.id,
            _channel_access_filter("view_channels"),
        )
        .limit(limit_per_role)
        .subquery()
        .lateral()
    )
    statement = (
        select(role_alias.id, candidates_subq.c.user_id)
        .select_from(role_alias)
        .join(candidates_subq, true())
        .where(role_alias.server_id == server_id, role_alias.id.in_(role_ids))
    )
    result = await session.execute(statement)
    grouped: dict[UUID, list[UUID]] = {role_id: [] for role_id in role_ids}
    for role_id, user_id in result.all():
        grouped[role_id].append(user_id)
    return grouped


async def find_everyone_mention_candidate_user_ids(
    session: AsyncSession,
    *,
    server_id: UUID,
    channel_id: UUID,
    limit: int = 1001,
) -> list[UUID]:
    """Expand everyone target to at most limit candidates in the channel.

    Bounds candidate selection to 1,001 rows. If the channel audience has >= 1,001
    visible members, caller detects excess immediately without unbounded loading.
    """
    statement = (
        select(Membership.user_id)
        .join(Server, Server.id == Membership.server_id)
        .join(Channel, and_(Channel.server_id == Server.id, Channel.id == channel_id))
        .where(
            Server.id == server_id,
            Server.suspended_at.is_(None),
            Server.deleted_at.is_(None),
            Channel.kind == "text",
            _channel_access_filter("view_channels"),
        )
        .limit(limit)
    )
    result = await session.execute(statement)
    return list(result.scalars().all())


async def find_mention_recipient_memberships(
    session: AsyncSession, *, server_id: UUID, user_ids: Sequence[UUID]
) -> list[ChannelMentionRecipient]:
    """Bind the already authorized bounded audience to its source membership in one query.

    The caller keeps the same repeatable-read snapshot used for permissions and
    channel visibility. No later HTTP lookup may replace these IDs after a rejoin.
    """
    if not user_ids:
        return []
    if len(user_ids) > 1000:
        raise ValueError("Mention audience exceeds the bounded membership lookup")
    rows = await session.execute(
        select(Membership.user_id, Membership.id)
        .where(Membership.server_id == server_id, Membership.user_id.in_(user_ids))
        .order_by(Membership.user_id)
    )
    return [
        ChannelMentionRecipient(user_id=user_id, membership_id=membership_id)
        for user_id, membership_id in rows.all()
    ]


async def find_visible_mention_option_users(
    session: AsyncSession,
    *,
    server_id: UUID,
    channel_id: UUID,
    limit: int,
    after: tuple[datetime, UUID] | None = None,
):
    """Read only visible user references using the existing membership keyset index.

    Visibility is evaluated before LIMIT with the same predicate as DIS-366.
    EXISTS checks avoid role-join duplication and per-member queries. Recipient
    mutes do not affect visibility; profile data belongs to Users, not this read.
    The caller owns author authorization and the repeatable-read transaction.
    """
    statement = (
        select(Membership.id, Membership.user_id, Membership.joined_at)
        .join(Server, Server.id == Membership.server_id)
        .join(Channel, and_(Channel.server_id == Server.id, Channel.id == channel_id))
        .where(
            Server.id == server_id,
            Server.suspended_at.is_(None),
            Server.deleted_at.is_(None),
            Channel.kind == "text",
            _channel_access_filter("view_channels"),
        )
        .order_by(Membership.joined_at, Membership.id)
        .limit(limit)
    )
    if after is not None:
        joined_at, membership_id = after
        statement = statement.where(
            or_(
                Membership.joined_at > joined_at,
                and_(Membership.joined_at == joined_at, Membership.id > membership_id),
            )
        )
    return (await session.execute(statement)).all()


async def find_mention_option_roles(
    session: AsyncSession,
    *,
    server_id: UUID,
    limit: int,
    after: tuple[int, UUID] | None = None,
):
    """Page same-server role identities without loading permissions or assignments.

    Existing server/hierarchy uniqueness supports the ordering. An empty role is
    still a valid mention target under DIS-366, so audience expansion is neither
    necessary nor appropriate for discovery. The caller checks mass authority.
    """
    statement = (
        select(Role.id, Role.name, Role.hierarchy_position)
        .where(Role.server_id == server_id)
        .order_by(Role.hierarchy_position, Role.id)
        .limit(limit)
    )
    if after is not None:
        hierarchy_position, role_id = after
        statement = statement.where(
            or_(
                Role.hierarchy_position > hierarchy_position,
                and_(Role.hierarchy_position == hierarchy_position, Role.id > role_id),
            )
        )
    return (await session.execute(statement)).all()
