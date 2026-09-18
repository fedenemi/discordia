"""Map community state owned exclusively by the Servers service."""

from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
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
    """Community root with deferred owner-membership and default-role references."""

    __tablename__ = "servers"
    __table_args__ = (
        UniqueConstraint(
            "created_by_user_id",
            "creation_request_id",
            name="uq_servers_created_by_user_id_creation_request_id",
        ),
        CheckConstraint("name = btrim(name) AND length(name) > 0", name="name_normalized"),
        CheckConstraint("access_version > 0", name="access_version"),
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
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    name: Mapped[str] = mapped_column(String(100))
    icon_url: Mapped[str | None] = mapped_column(Text)
    created_by_user_id: Mapped[UUID] = mapped_column()
    creation_request_id: Mapped[UUID] = mapped_column()
    owner_membership_id: Mapped[UUID] = mapped_column()
    default_role_id: Mapped[UUID] = mapped_column()
    access_version: Mapped[int] = mapped_column(BigInteger, server_default="1")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Membership(Base):
    """One current membership incarnation for a user in a community."""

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
    """Bounded-use invitation storing only its token verification hash."""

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
    """Optional display grouping scoped by stable ID to one community."""

    __tablename__ = "categories"
    __table_args__ = (
        UniqueConstraint("server_id", "id", name="uq_categories_server_id_id"),
        CheckConstraint("name = btrim(name) AND length(name) > 0", name="name_normalized"),
        Index("ix_categories_server_created_at_id", "server_id", "created_at", "id"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    server_id: Mapped[UUID] = mapped_column(ForeignKey("servers.id", ondelete="RESTRICT"))
    name: Mapped[str] = mapped_column(String(100))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Channel(Base):
    """Text or voice channel with null-aware scoped-name uniqueness."""

    __tablename__ = "channels"
    __table_args__ = (
        UniqueConstraint(
            "server_id",
            "category_id",
            "name",
            name="uq_channels_server_id_category_id_name",
            postgresql_nulls_not_distinct=True,
        ),
        CheckConstraint(
            "name = lower(btrim(name)) AND length(name) > 0",
            name="name_normalized",
        ),
        CheckConstraint("kind IN ('text', 'voice')", name="kind"),
        CheckConstraint("version > 0", name="version"),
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
    version: Mapped[int] = mapped_column(BigInteger, server_default="1")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Role(Base):
    """Versioned community role ordered by a unique hierarchy position."""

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


class RolePermission(Base):
    """One approved permission grant attached to a community role."""

    __tablename__ = "role_permissions"
    __table_args__ = (
        CheckConstraint(
            "permission IN ('view_channels', 'send_messages', 'connect_voice', 'speak', "
            "'create_invites', 'manage_channels', 'manage_roles', 'ban_members', "
            "'administrator')",
            name="permission",
        ),
    )

    role_id: Mapped[UUID] = mapped_column(
        ForeignKey("roles.id", ondelete="RESTRICT"),
        primary_key=True,
    )
    permission: Mapped[str] = mapped_column(String(32), primary_key=True)


class MembershipRole(Base):
    """Explicit role assignment fenced to one membership incarnation and server."""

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


class ServerBan(Base):
    """Retained ban command with at most one active ban per user and server."""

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


class OwnershipTransfer(Base):
    """Explicit ownership proposal retaining historical external identifiers."""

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
    """Minimal tombstone tracking both remote channel-purge acknowledgements."""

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


class CommunityOutbox(Base):
    """Durable requests for the three approved community event contracts."""

    __tablename__ = "community_outbox"
    __table_args__ = (
        CheckConstraint("access_version > 0", name="access_version"),
        CheckConstraint("jsonb_typeof(payload) = 'object'", name="payload_object"),
        CheckConstraint("attempt_count >= 0", name="attempt_count"),
        CheckConstraint("published_at IS NULL OR failed_at IS NULL", name="terminal_state"),
        CheckConstraint(
            "event_type IN ('servers.membership_changed.v1', "
            "'servers.permissions_changed.v1', 'servers.channel_deleted.v1')",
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
