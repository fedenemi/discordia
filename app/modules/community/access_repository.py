"""Read current channel authority from role grants and channel exceptions.

These SQL predicates are shared by navigation, direct decisions and bounded
visibility pages. Rules stay in the owning Servers database, with explicit deny
or allow resolved by assigned-role hierarchy. A statement result is a snapshot, never a lease
against a later save; mute and channel-kind checks remain independent of grants.
"""

from dataclasses import dataclass
from datetime import datetime
from uuid import UUID

from sqlalchemy import and_, case, exists, false, func, or_, select, true
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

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


def _channel_access_statement(
    user_id: UUID, server_id: UUID | None, channel_id: UUID, permission: str
):
    """Build one snapshot of membership, kind, mute, grants and access revision.

    This is the complete operation predicate: owner/admin bypass affects grants
    only, and voice_participation uses connect_voice plus the current mute fence.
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
