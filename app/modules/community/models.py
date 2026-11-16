"""Map the community invariants enforced by the Servers database.

Servers is the source of truth for community membership and permission state. These
models use scoped foreign keys, uniqueness, lifecycle checks, and stable identifiers to
keep one community from referencing another and to preserve concurrency fences. The
schema does not itself authorize operations or publish events; application workflows
must lock, recheck, and write the constrained rows in the documented order.
"""

from datetime import date, datetime
from uuid import UUID, uuid4

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
    func,
    literal_column,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class Server(Base):
    """Anchor community ownership, default access, and server-wide revisions.

    Owner membership and default role must belong to this same server. Their composite
    foreign keys are deferred so bootstrap can insert the mutually dependent root,
    membership, and role in one transaction, while commit still rejects missing or
    cross-community references. ``access_version`` is the monotonic value carried by
    permission-sensitive events; the schema stores it but workflows decide when to
    advance it. ``order_version`` is a separate optimistic fence for category and
    channel ordering so presentation changes do not impersonate access changes.
    ``settings_version`` independently versions the name and image references;
    metadata changes must not advance either access or ordering revisions. Its
    database default also gives pre-settings servers a real initial revision.
    ``live_seq`` orders client-facing live events for this server; it only lets a
    client detect regression and is neither contiguous per client nor a lease.
    """

    __tablename__ = "servers"
    __table_args__ = (
        UniqueConstraint(
            "created_by_user_id",
            "creation_request_id",
            name="uq_servers_created_by_user_id_creation_request_id",
        ),
        CheckConstraint("name = btrim(name) AND length(name) > 0", name="name_normalized"),
        CheckConstraint("access_version > 0", name="access_version"),
        CheckConstraint("order_version > 0", name="order_version"),
        CheckConstraint("settings_version > 0", name="settings_version"),
        CheckConstraint("forbidden_words_version > 0", name="forbidden_words_version"),
        CheckConstraint("live_seq > 0", name="live_seq"),
        CheckConstraint(
            "(suspended_at IS NULL) = (suspended_by_user_id IS NULL) "
            "AND (suspended_at IS NOT NULL OR suspension_reason IS NULL)",
            name="suspension_pair",
        ),
        CheckConstraint(
            "(deleted_at IS NULL AND deleted_by_user_id IS NULL "
            "AND owner_membership_id IS NOT NULL AND default_role_id IS NOT NULL) OR "
            "(deleted_at IS NOT NULL AND deleted_by_user_id IS NOT NULL "
            "AND owner_membership_id IS NULL AND default_role_id IS NULL)",
            name="deletion_state",
        ),
        ForeignKeyConstraint(
            ["id", "owner_membership_id"],
            ["memberships.server_id", "memberships.id"],
            name="fk_servers_owner_membership",
            ondelete="NO ACTION",
            deferrable=True,
            initially="DEFERRED",
            use_alter=True,
        ),
        ForeignKeyConstraint(
            ["id", "default_role_id"],
            ["roles.server_id", "roles.id"],
            name="fk_servers_default_role",
            ondelete="NO ACTION",
            deferrable=True,
            initially="DEFERRED",
            use_alter=True,
        ),
        Index("ix_servers_created_at_id", "created_at", "id"),
        Index(
            "ix_servers_name_prefix",
            literal_column("lower(name)").label("name_lower"),
            postgresql_ops={"name_lower": "text_pattern_ops"},
        ),
        Index(
            "ix_servers_suspended",
            "suspended_at",
            "id",
            postgresql_where=text("suspended_at IS NOT NULL"),
        ),
        Index(
            "ix_servers_deleted",
            "deleted_at",
            "id",
            postgresql_where=text("deleted_at IS NOT NULL"),
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    name: Mapped[str] = mapped_column(String(100))
    icon_url: Mapped[str | None] = mapped_column(Text)
    banner_url: Mapped[str | None] = mapped_column(Text)
    settings_version: Mapped[int] = mapped_column(BigInteger, server_default=text("1"))
    forbidden_words_version: Mapped[int] = mapped_column(BigInteger, server_default=text("1"))
    created_by_user_id: Mapped[UUID] = mapped_column()
    creation_request_id: Mapped[UUID] = mapped_column()
    owner_membership_id: Mapped[UUID | None] = mapped_column()
    default_role_id: Mapped[UUID | None] = mapped_column()
    access_version: Mapped[int] = mapped_column(BigInteger, server_default="1")
    order_version: Mapped[int] = mapped_column(BigInteger, server_default="1")
    live_seq: Mapped[int] = mapped_column(BigInteger, server_default=text("1"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    suspended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    suspended_by_user_id: Mapped[UUID | None] = mapped_column()
    suspension_reason: Mapped[str | None] = mapped_column(String(500))
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    deleted_by_user_id: Mapped[UUID | None] = mapped_column()


class Membership(Base):
    """Represent one current incarnation of a user's community membership.

    A user has at most one row per server, but leaving and later rejoining receives a
    new membership ID. References such as role assignments and ownership proposals use
    that ID so authority attached to an old incarnation cannot silently transfer to a
    new join. The table records membership state only; callers still enforce bans,
    authorization, and server-level lock ordering.
    """

    __tablename__ = "memberships"
    __table_args__ = (
        UniqueConstraint("server_id", "user_id", name="uq_memberships_server_id_user_id"),
        UniqueConstraint("server_id", "id", name="uq_memberships_server_id_id"),
        Index("ix_memberships_user_joined_at_id", "user_id", "joined_at", "id"),
        Index("ix_memberships_server_joined_at_id", "server_id", "joined_at", "id"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    server_id: Mapped[UUID] = mapped_column(ForeignKey("servers.id", ondelete="RESTRICT"))
    user_id: Mapped[UUID] = mapped_column()
    joined_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Invitation(Base):
    """Store bounded invitation state without retaining a usable bearer token.

    Only a 32-byte lookup hash is persisted, limiting the effect of ordinary database
    inspection. Expiry, revocation, and maximum-use constraints reject impossible rows,
    but they do not by themselves make redemption single-winner: a consumer must lock
    the server and invitation, recheck eligibility, then increment ``use_count`` in the
    same transaction.
    """

    __tablename__ = "invitations"
    __table_args__ = (
        UniqueConstraint("token_hash", name="uq_invitations_token_hash"),
        CheckConstraint("octet_length(token_hash) = 32", name="hash_length"),
        CheckConstraint("use_count >= 0", name="use_count"),
        CheckConstraint(
            "max_uses IS NULL OR (max_uses > 0 AND max_uses >= use_count)",
            name="max_uses",
        ),
        CheckConstraint("expires_at IS NULL OR expires_at > created_at", name="expiry"),
        CheckConstraint("revoked_at IS NULL OR revoked_at >= created_at", name="revocation"),
        Index("ix_invitations_server_created_at_id", "server_id", "created_at", "id"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    server_id: Mapped[UUID] = mapped_column(ForeignKey("servers.id", ondelete="RESTRICT"))
    created_by_user_id: Mapped[UUID] = mapped_column()
    token_hash: Mapped[bytes] = mapped_column(LargeBinary)
    max_uses: Mapped[int | None] = mapped_column(Integer)
    use_count: Mapped[int] = mapped_column(Integer, server_default="0")
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Category(Base):
    """Name one optional, server-scoped grouping for navigation channels.

    General deliberately has no category row: a channel with a null
    ``category_id`` belongs to that synthetic grouping. Names remain unique per
    server so navigation can address one category without ambiguous display
    labels; the database constraint also closes concurrent creation races that
    pass the service-level duplicate check.
    """

    __tablename__ = "categories"
    __table_args__ = (
        UniqueConstraint("server_id", "id", name="uq_categories_server_id_id"),
        UniqueConstraint("server_id", "name", name="uq_categories_server_id_name"),
        UniqueConstraint(
            "server_id",
            "position",
            name="uq_categories_server_id_position",
            deferrable=True,
            initially="DEFERRED",
        ),
        CheckConstraint("name = btrim(name) AND length(name) > 0", name="name_normalized"),
        CheckConstraint("position >= 0", name="position"),
        Index("ix_categories_server_created_at_id", "server_id", "created_at", "id"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    server_id: Mapped[UUID] = mapped_column(ForeignKey("servers.id", ondelete="RESTRICT"))
    name: Mapped[str] = mapped_column(String(100))
    position: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Channel(Base):
    """Keep a versioned text or voice channel inside one community and category.

    The composite category reference prevents cross-server placement. PostgreSQL's
    nulls-not-distinct uniqueness also treats uncategorized channels as one scope, so
    two top-level channels of the same kind-independent name cannot slip through the
    usual ``NULL`` exception. ``version`` lets metadata edits reject stale forms.
    ``permissions_version`` independently protects the whole channel rule set and
    survives clearing its last exception, so an old form cannot become current again.
    """

    __tablename__ = "channels"
    __table_args__ = (
        UniqueConstraint("server_id", "id", name="uq_channels_server_id_id"),
        UniqueConstraint(
            "server_id",
            "category_id",
            "name",
            name="uq_channels_server_id_category_id_name",
            postgresql_nulls_not_distinct=True,
        ),
        UniqueConstraint(
            "server_id",
            "category_id",
            "position",
            name="uq_channels_server_id_category_id_position",
            deferrable=True,
            initially="DEFERRED",
            postgresql_nulls_not_distinct=True,
        ),
        CheckConstraint(
            "name = lower(btrim(name)) AND length(name) > 0",
            name="name_normalized",
        ),
        CheckConstraint("kind IN ('text', 'voice')", name="kind"),
        CheckConstraint("position >= 0", name="position"),
        CheckConstraint("version > 0", name="version"),
        CheckConstraint("permissions_version > 0", name="permissions_version"),
        ForeignKeyConstraint(
            ["server_id", "category_id"],
            ["categories.server_id", "categories.id"],
            name="fk_channels_category",
            ondelete="RESTRICT",
        ),
        Index(
            "ix_channels_server_category_created_at_id",
            "server_id",
            "category_id",
            "created_at",
            "id",
        ),
        Index(
            "ix_channels_server_text_created_at_id",
            "server_id",
            "created_at",
            "id",
            postgresql_where=text("kind = 'text'"),
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    server_id: Mapped[UUID] = mapped_column(ForeignKey("servers.id", ondelete="RESTRICT"))
    category_id: Mapped[UUID | None] = mapped_column()
    name: Mapped[str] = mapped_column(String(100))
    kind: Mapped[str] = mapped_column(String(8))
    topic: Mapped[str] = mapped_column(String(1024), server_default="")
    permissions_version: Mapped[int] = mapped_column(BigInteger, server_default=text("1"))
    position: Mapped[int] = mapped_column(Integer)
    version: Mapped[int] = mapped_column(BigInteger, server_default="1")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Role(Base):
    """Give a server role a unique persisted hierarchy position and revision.

    Position zero is the fixed base role. Smaller positive values are stronger
    for moderation, reorder ceilings, and channel-rule precedence. The role row
    grants no access by itself because permissions and membership assignments
    remain explicit, server-scoped records. Role-changing workflows own policy
    and increment ``version`` when permissions or hierarchy position changes.
    """

    __tablename__ = "roles"
    __table_args__ = (
        UniqueConstraint("server_id", "id", name="uq_roles_server_id_id"),
        UniqueConstraint(
            "server_id",
            "hierarchy_position",
            name="uq_roles_server_id_hierarchy_position",
        ),
        CheckConstraint("name = btrim(name) AND length(name) > 0", name="name_normalized"),
        CheckConstraint("hierarchy_position >= 0", name="hierarchy_position"),
        CheckConstraint("version > 0", name="version"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    server_id: Mapped[UUID] = mapped_column(ForeignKey("servers.id", ondelete="RESTRICT"))
    name: Mapped[str] = mapped_column(String(100))
    hierarchy_position: Mapped[int] = mapped_column(Integer)
    version: Mapped[int] = mapped_column(BigInteger, server_default="1")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class ChannelRoleOverride(Base):
    """Store one explicit channel allow or deny for a same-server role.

    Absence means inheritance; the channel retains the edit revision even when
    its last rule is cleared. Composite foreign keys prevent cross-server rules
    and cascade only when their owning channel or role disappears. The primary
    key permits one effect per permission, so contradictory rules cannot commit.
    Servers combines these rows with current assignments at decision time; they
    never change the role's server-wide grants or authorize another service.
    """

    __tablename__ = "channel_role_overrides"
    __table_args__ = (
        ForeignKeyConstraint(
            ["server_id", "channel_id"],
            ["channels.server_id", "channels.id"],
            name="fk_channel_role_overrides_channel",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["server_id", "role_id"],
            ["roles.server_id", "roles.id"],
            name="fk_channel_role_overrides_role",
            ondelete="CASCADE",
        ),
        CheckConstraint(
            "permission IN ('view_channels', 'send_messages', 'manage_messages', "
            "'add_reactions', 'connect_voice', 'speak')",
            name="permission",
        ),
        CheckConstraint("effect IN ('allow', 'deny')", name="effect"),
        Index(
            "ix_channel_role_overrides_server_role_channel", "server_id", "role_id", "channel_id"
        ),
    )

    server_id: Mapped[UUID] = mapped_column(
        ForeignKey("servers.id", ondelete="RESTRICT"), primary_key=True
    )
    channel_id: Mapped[UUID] = mapped_column(primary_key=True)
    role_id: Mapped[UUID] = mapped_column(primary_key=True)
    permission: Mapped[str] = mapped_column(String(32), primary_key=True)
    effect: Mapped[str] = mapped_column(String(5))


class RolePermission(Base):
    """Grant one allowlisted community capability to a role.

    The database rejects unknown permission names so stored authority cannot exceed the
    vocabulary understood by Servers. Absence means no grant; this table contains no
    deny rule; channel exceptions live separately. ``administrator`` remains an
    application authorization decision rather than an implicit database shortcut.
    """

    __tablename__ = "role_permissions"
    __table_args__ = (
        CheckConstraint(
            "permission IN ('view_channels', 'send_messages', 'connect_voice', 'speak', "
            "'create_invites', 'manage_channels', 'manage_roles', 'ban_members', "
            "'manage_messages', 'administrator', 'add_reactions', 'mention_everyone', "
            "'manage_emojis')",
            name="permission",
        ),
    )

    role_id: Mapped[UUID] = mapped_column(
        ForeignKey("roles.id", ondelete="RESTRICT"),
        primary_key=True,
    )
    permission: Mapped[str] = mapped_column(String(32), primary_key=True)


class MembershipRole(Base):
    """Fence an explicit role assignment to one membership incarnation and server.

    Composite foreign keys require membership and role to belong to the recorded
    community, preventing cross-server authority. Deleting a non-owner membership
    cascades its assignments, so a later rejoin with a new membership ID does not regain
    old roles; role deletion is restricted so authority is never discarded implicitly.
    """

    __tablename__ = "membership_roles"
    __table_args__ = (
        ForeignKeyConstraint(
            ["server_id", "membership_id"],
            ["memberships.server_id", "memberships.id"],
            name="fk_membership_roles_membership",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["server_id", "role_id"],
            ["roles.server_id", "roles.id"],
            name="fk_membership_roles_role",
            ondelete="RESTRICT",
        ),
        Index(
            "ix_membership_roles_server_role_membership",
            "server_id",
            "role_id",
            "membership_id",
        ),
    )

    server_id: Mapped[UUID] = mapped_column(ForeignKey("servers.id", ondelete="RESTRICT"))
    membership_id: Mapped[UUID] = mapped_column(primary_key=True)
    role_id: Mapped[UUID] = mapped_column(primary_key=True)
    assigned_by_user_id: Mapped[UUID | None] = mapped_column()
    assigned_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )


class MemberMute(Base):
    """Retain a temporary restriction for one membership incarnation.

    The composite membership reference prevents a mute from crossing community
    boundaries and removes it when that exact membership leaves. Request identity
    makes retries recognizable, while service-level server locking serializes the
    time-dependent "one effective mute" rule that cannot be expressed safely with
    a partial unique index using ``now()``. Revocation retains the audit row; current
    access decisions ignore it once revoked or expired.
    """

    __tablename__ = "member_mutes"
    __table_args__ = (
        UniqueConstraint(
            "server_id",
            "created_by_user_id",
            "request_id",
            name="uq_member_mutes_server_actor_request",
        ),
        ForeignKeyConstraint(
            ["server_id", "membership_id"],
            ["memberships.server_id", "memberships.id"],
            name="fk_member_mutes_membership",
            ondelete="CASCADE",
        ),
        CheckConstraint("expires_at > created_at", name="expiry"),
        CheckConstraint(
            "(revoked_at IS NULL) = (revoked_by_user_id IS NULL)",
            name="revocation_pair",
        ),
        CheckConstraint("revoked_at IS NULL OR revoked_at >= created_at", name="revocation"),
        Index(
            "ix_member_mutes_server_membership_expires_at",
            "server_id",
            "membership_id",
            "expires_at",
            postgresql_where=text("revoked_at IS NULL"),
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    server_id: Mapped[UUID] = mapped_column(ForeignKey("servers.id", ondelete="RESTRICT"))
    membership_id: Mapped[UUID] = mapped_column()
    created_by_user_id: Mapped[UUID] = mapped_column()
    request_id: Mapped[UUID] = mapped_column()
    reason: Mapped[str | None] = mapped_column(String(500))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    revoked_by_user_id: Mapped[UUID | None] = mapped_column()


class ServerBan(Base):
    """Retain moderation history while allowing only one active community ban.

    Actor plus request ID makes a repeated moderation command identifiable, while the
    partial unique index prevents two active bans for the same target. Revocation keeps
    the original row and requires timestamp and actor together. Join/ban workflows must
    still lock the server and recheck this state; constraints alone do not serialize a
    concurrent membership insertion.
    """

    __tablename__ = "server_bans"
    __table_args__ = (
        UniqueConstraint(
            "server_id",
            "created_by_user_id",
            "request_id",
            name="uq_server_bans_server_actor_request",
        ),
        CheckConstraint(
            "(revoked_at IS NULL) = (revoked_by_user_id IS NULL)",
            name="revocation_pair",
        ),
        CheckConstraint("revoked_at IS NULL OR revoked_at >= created_at", name="revocation"),
        Index(
            "uq_server_bans_active_user",
            "server_id",
            "user_id",
            unique=True,
            postgresql_where=text("revoked_at IS NULL"),
        ),
        Index("ix_server_bans_server_created_at_id", "server_id", "created_at", "id"),
        Index(
            "ix_server_bans_revoked_at_id",
            "revoked_at",
            "id",
            postgresql_where=text("revoked_at IS NOT NULL"),
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    server_id: Mapped[UUID] = mapped_column(ForeignKey("servers.id", ondelete="RESTRICT"))
    user_id: Mapped[UUID] = mapped_column()
    created_by_user_id: Mapped[UUID] = mapped_column()
    request_id: Mapped[UUID] = mapped_column()
    reason: Mapped[str | None] = mapped_column(String(500))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    revoked_by_user_id: Mapped[UUID | None] = mapped_column()


class ModerationAuditEntry(Base):
    """Retain immutable server moderation facts independently of membership rows.

    Local mute and ban workflows write these rows in their authoritative transaction.
    Communications events use ``source_event_id`` only for at-least-once deduplication;
    that transport identity is never part of the public response.
    """

    __tablename__ = "moderation_audit_entries"
    __table_args__ = (
        UniqueConstraint(
            "source_event_id",
            name="uq_moderation_audit_entries_source_event_id",
        ),
        CheckConstraint(
            "action IN ('member_muted', 'member_mute_revoked', 'user_banned', "
            "'user_ban_revoked', 'message_deleted_by_moderator')",
            name="action",
        ),
        CheckConstraint(
            "(action = 'message_deleted_by_moderator' AND channel_id IS NOT NULL "
            "AND message_id IS NOT NULL AND source_event_id IS NOT NULL) OR "
            "(action <> 'message_deleted_by_moderator' AND channel_id IS NULL "
            "AND message_id IS NULL AND source_event_id IS NULL)",
            name="source_shape",
        ),
        Index(
            "ix_moderation_audit_entries_server_occurred_at_id",
            "server_id",
            "occurred_at",
            "id",
        ),
        Index(
            "ix_moderation_audit_entries_target_occurred_at_id",
            "target_user_id",
            "occurred_at",
            "id",
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    server_id: Mapped[UUID] = mapped_column(ForeignKey("servers.id", ondelete="RESTRICT"))
    action: Mapped[str] = mapped_column(String(40))
    actor_user_id: Mapped[UUID] = mapped_column()
    target_user_id: Mapped[UUID] = mapped_column()
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    channel_id: Mapped[UUID | None] = mapped_column()
    message_id: Mapped[UUID | None] = mapped_column()
    source_event_id: Mapped[UUID | None] = mapped_column()


class ModerationReport(Base):
    """Retain one member-submitted moderation report independently of its target.

    Reporter, target, and reviewer identities are stable user UUIDs rather than
    membership foreign keys so ordinary departure cannot erase review evidence.
    Message reports retain only Communications-owned identifiers and immutable
    metadata, never content. Two partial unique indexes make the business meaning
    of "already pending" safe under concurrent requests; the service still takes
    the server mutation fence so it can return deterministic retry and conflict
    results before PostgreSQL becomes the final backstop.
    """

    __tablename__ = "moderation_reports"
    __table_args__ = (
        UniqueConstraint(
            "server_id",
            "reporter_user_id",
            "request_id",
            name="uq_moderation_reports_server_reporter_request",
        ),
        CheckConstraint("reporter_user_id <> target_user_id", name="different_users"),
        CheckConstraint(
            "reason = btrim(reason) AND length(reason) > 0",
            name="reason_normalized",
        ),
        CheckConstraint(
            "(target_type = 'user' AND channel_id IS NULL AND message_id IS NULL "
            "AND message_created_at IS NULL) OR "
            "(target_type = 'message' AND channel_id IS NOT NULL AND message_id IS NOT NULL "
            "AND message_created_at IS NOT NULL)",
            name="target_shape",
        ),
        CheckConstraint(
            "(status = 'pending' AND resolved_at IS NULL AND resolved_by_user_id IS NULL) OR "
            "(status IN ('reviewed', 'dismissed') AND resolved_at IS NOT NULL "
            "AND resolved_by_user_id IS NOT NULL)",
            name="resolution_state",
        ),
        CheckConstraint("resolved_at IS NULL OR resolved_at >= created_at", name="resolution_time"),
        Index(
            "uq_moderation_reports_pending_user",
            "server_id",
            "reporter_user_id",
            "target_user_id",
            unique=True,
            postgresql_where=text("status = 'pending' AND target_type = 'user'"),
        ),
        Index(
            "uq_moderation_reports_pending_message",
            "server_id",
            "reporter_user_id",
            "channel_id",
            "message_id",
            unique=True,
            postgresql_where=text("status = 'pending' AND target_type = 'message'"),
        ),
        Index(
            "ix_moderation_reports_server_status_created_at_id",
            "server_id",
            "status",
            "created_at",
            "id",
        ),
        Index(
            "ix_moderation_reports_target_created_at_id",
            "target_user_id",
            "created_at",
            "id",
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    server_id: Mapped[UUID] = mapped_column(ForeignKey("servers.id", ondelete="RESTRICT"))
    reporter_user_id: Mapped[UUID] = mapped_column()
    request_id: Mapped[UUID] = mapped_column()
    target_type: Mapped[str] = mapped_column(String(7))
    target_user_id: Mapped[UUID] = mapped_column()
    channel_id: Mapped[UUID | None] = mapped_column()
    message_id: Mapped[UUID | None] = mapped_column()
    message_created_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    reason: Mapped[str] = mapped_column(String(500))
    status: Mapped[str] = mapped_column(String(9), server_default="pending")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    resolved_by_user_id: Mapped[UUID | None] = mapped_column()


class OwnershipTransfer(Base):
    """Retain an explicit ownership proposal and its historical participants.

    At most one proposal may be pending for a server, and resolution time must agree
    with terminal status. ``target_membership_id`` is intentionally not a foreign key:
    departure must not erase transfer history. Acceptance must therefore lock the
    server and recheck that the same membership incarnation still belongs to the target
    user before changing ownership; the schema alone does not perform that workflow.
    """

    __tablename__ = "ownership_transfers"
    __table_args__ = (
        CheckConstraint("from_user_id <> to_user_id", name="different_users"),
        CheckConstraint(
            "status IN ('pending', 'accepted', 'rejected', 'cancelled')",
            name="status",
        ),
        CheckConstraint(
            "(status = 'pending') = (resolved_at IS NULL)",
            name="resolution",
        ),
        Index(
            "uq_ownership_transfers_pending_server",
            "server_id",
            unique=True,
            postgresql_where=text("status = 'pending'"),
        ),
        Index(
            "ix_ownership_transfers_server_created_at_id",
            "server_id",
            "created_at",
            "id",
        ),
        Index(
            "ix_ownership_transfers_recipient_pending",
            "to_user_id",
            "created_at",
            "id",
            postgresql_where=text("status = 'pending'"),
        ),
        Index(
            "ix_ownership_transfers_resolved_at_id",
            "resolved_at",
            "id",
            postgresql_where=text("resolved_at IS NOT NULL"),
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    server_id: Mapped[UUID] = mapped_column(ForeignKey("servers.id", ondelete="RESTRICT"))
    from_user_id: Mapped[UUID] = mapped_column()
    to_user_id: Mapped[UUID] = mapped_column()
    target_membership_id: Mapped[UUID] = mapped_column()
    status: Mapped[str] = mapped_column(String(16), server_default="pending")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ChannelDeletion(Base):
    """Retain a deletion fence until both remote data owners acknowledge purging.

    The tombstone survives removal of the channel row and carries the server access
    version that made the deletion authoritative. Communications and Notifications can
    set their separate acknowledgement timestamps conditionally, making redelivery
    idempotent. Neither acknowledgement proves the other completed, so cleanup must not
    discard this record until both are present.
    """

    __tablename__ = "channel_deletions"
    __table_args__ = (
        CheckConstraint("access_version > 0", name="access_version"),
        CheckConstraint(
            "messages_purged_at IS NULL OR messages_purged_at >= requested_at",
            name="messages_purge_time",
        ),
        CheckConstraint(
            "notifications_purged_at IS NULL OR notifications_purged_at >= requested_at",
            name="notifications_purge_time",
        ),
        Index(
            "ix_channel_deletions_unfinished",
            "requested_at",
            "channel_id",
            postgresql_where=text("messages_purged_at IS NULL OR notifications_purged_at IS NULL"),
        ),
    )

    channel_id: Mapped[UUID] = mapped_column(primary_key=True)
    server_id: Mapped[UUID] = mapped_column(ForeignKey("servers.id", ondelete="RESTRICT"))
    requested_by_user_id: Mapped[UUID | None] = mapped_column()
    access_version: Mapped[int] = mapped_column(BigInteger)
    requested_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    messages_purged_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    notifications_purged_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ServerDeletion(Base):
    """Retain the terminal server operation and its two independent receipts.

    The active community graph is removed in the transaction that creates this row.
    Its stable source event identifies every retry across the three owning services.
    Servers closes the operation only after Communications and Notifications have each
    acknowledged that their own data is gone; no field can reactivate the retained root.
    """

    __tablename__ = "server_deletions"
    __table_args__ = (
        UniqueConstraint("deletion_event_id", name="uq_server_deletions_event_id"),
        CheckConstraint("access_version > 0", name="access_version"),
        CheckConstraint(
            "communications_acknowledged_at IS NULL "
            "OR communications_acknowledged_at >= requested_at",
            name="communications_acknowledgement_time",
        ),
        CheckConstraint(
            "notifications_acknowledged_at IS NULL "
            "OR notifications_acknowledged_at >= requested_at",
            name="notifications_acknowledgement_time",
        ),
        CheckConstraint(
            "(completed_at IS NOT NULL) = "
            "(communications_acknowledged_at IS NOT NULL "
            "AND notifications_acknowledged_at IS NOT NULL) "
            "AND (completed_at IS NULL OR "
            "(completed_at >= communications_acknowledged_at "
            "AND completed_at >= notifications_acknowledged_at))",
            name="completion_state",
        ),
        Index(
            "ix_server_deletions_unfinished",
            "requested_at",
            "server_id",
            postgresql_where=text("completed_at IS NULL"),
        ),
    )

    server_id: Mapped[UUID] = mapped_column(
        ForeignKey("servers.id", ondelete="RESTRICT"), primary_key=True
    )
    deletion_event_id: Mapped[UUID] = mapped_column()
    server_name: Mapped[str] = mapped_column(String(100))
    requested_by_user_id: Mapped[UUID] = mapped_column()
    access_version: Mapped[int] = mapped_column(BigInteger)
    requested_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    communications_acknowledged_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    notifications_acknowledged_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class CommunityOutbox(Base):
    """Persist approved community event intent beside the authoritative state change.

    The stable row ID, event allowlist, payload object, and ``access_version`` provide
    the fence consumers need to reject stale membership, permission, or channel-deletion
    information. Pending, published, and failed fields record producer progress for a
    background publisher. A broker confirmation can precede the row's published
    commit, so a crash can deliver the same stable event again. This row records
    publication intent and progress, not exactly-once delivery or consumer completion.
    Settings events carry their independent decimal settings revision in the payload;
    the common access-version column does not become a metadata revision. Admitting
    that event type here does not enable a producer or publisher for it.
    """

    __tablename__ = "community_outbox"
    __table_args__ = (
        CheckConstraint("access_version > 0", name="access_version"),
        CheckConstraint("jsonb_typeof(payload) = 'object'", name="payload_object"),
        CheckConstraint("attempt_count >= 0", name="attempt_count"),
        CheckConstraint("published_at IS NULL OR failed_at IS NULL", name="terminal_state"),
        CheckConstraint(
            "event_type IN ('servers.membership_changed.v1', "
            "'servers.permissions_changed.v1', 'servers.channel_deleted.v1', "
            "'servers.access_changed.v1', 'servers.server_deleted.v1', "
            "'servers.settings_changed.v1', 'servers.live_dispatch.v1')",
            name="event_type",
        ),
        Index(
            "ix_community_outbox_pending",
            "available_at",
            "id",
            postgresql_where=text("published_at IS NULL AND failed_at IS NULL"),
        ),
        Index(
            "ix_community_outbox_published",
            "published_at",
            "id",
            postgresql_where=text("published_at IS NOT NULL"),
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    server_id: Mapped[UUID] = mapped_column(ForeignKey("servers.id", ondelete="RESTRICT"))
    event_type: Mapped[str] = mapped_column(String(64))
    access_version: Mapped[int] = mapped_column(BigInteger)
    payload: Mapped[dict[str, object]] = mapped_column(JSONB)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    available_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    failed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    attempt_count: Mapped[int] = mapped_column(Integer, server_default="0")
    last_error_code: Mapped[str | None] = mapped_column(String(64))


class ServerFirstJoin(Base):
    """Retain membership history across departure without retaining role authority.

    Legacy removal events can prove prior membership without its original join
    instant; their nullable date prevents invented historical counts. Terminal
    server deletion removes these server-owned references under its existing fence.
    """

    __tablename__ = "server_first_joins"
    __table_args__ = (Index("ix_server_first_joins_server_joined", "server_id", "joined_at"),)
    server_id: Mapped[UUID] = mapped_column(
        ForeignKey("servers.id", ondelete="RESTRICT"), primary_key=True
    )
    user_id: Mapped[UUID] = mapped_column(primary_key=True)
    joined_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ServerMetricsState(Base):
    """Store migration-owned coverage; runtime cannot rewrite the tracking cutover."""

    __tablename__ = "server_metrics_state"
    __table_args__ = (CheckConstraint("id = 1", name="singleton"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    membership_started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class ServerMembershipDay(Base):
    """Retain the last committed membership count recorded on each changed UTC day.

    Bootstrap records its creation-day baseline; later membership writers replace
    today's snapshot under the root lock in their transaction. Unchanged days
    inherit the preceding count when read;
    no scheduled job or broker delivery is needed. These aggregates contain no
    user identifiers and are removed by the existing terminal server purge.
    """

    __tablename__ = "server_membership_days"
    __table_args__ = (CheckConstraint("member_count >= 0", name="nonnegative"),)
    server_id: Mapped[UUID] = mapped_column(
        ForeignKey("servers.id", ondelete="RESTRICT"), primary_key=True
    )
    day: Mapped[date] = mapped_column(Date, primary_key=True)
    member_count: Mapped[int] = mapped_column(BigInteger)


class ForbiddenWord(Base):
    """Store a normalized word belonging to one server."""

    __tablename__ = "forbidden_words"

    server_id: Mapped[UUID] = mapped_column(
        ForeignKey("servers.id", ondelete="RESTRICT"), primary_key=True
    )
    word: Mapped[str] = mapped_column(String(64), primary_key=True)


class CustomEmoji(Base):
    """Store one immutable custom emoji uploaded to a server's bounded catalog.

    Message tokens and Communications reactions reference ``id`` and ``name``, so
    neither is ever updated; deletion removes the row and leaves historical
    content untouched. The per-server name is unique among current emojis only,
    and the capacity limit is enforced by the service under the server fence.
    """

    __tablename__ = "custom_emojis"
    __table_args__ = (
        CheckConstraint("name ~ '^[A-Za-z0-9_]{2,32}$'", name="name"),
        UniqueConstraint("server_id", "name", name="uq_custom_emojis_server_id_name"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    server_id: Mapped[UUID] = mapped_column(ForeignKey("servers.id", ondelete="RESTRICT"))
    name: Mapped[str] = mapped_column(String(32))
    image_url: Mapped[str] = mapped_column(Text)
    created_by: Mapped[UUID]
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
