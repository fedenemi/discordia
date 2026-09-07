"""Create the initial Servers community schema and runtime grants.

Revision ID: 0001_community_schema
Revises:
Create Date: 2026-09-06
"""

import re
from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import context, op

revision: str = "0001_community_schema"
down_revision: str | Sequence[str] | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ROLE_PATTERN = re.compile(r"^[a-z_][a-z0-9_]{0,62}$")
_TABLES = (
    "servers",
    "memberships",
    "invitations",
    "categories",
    "channels",
    "roles",
    "role_permissions",
    "membership_roles",
    "server_bans",
    "ownership_transfers",
    "channel_deletions",
    "community_outbox",
)


def _quoted_runtime_role() -> str:
    """Return the validated and quoted role supplied by the migration process."""
    runtime_role = context.config.attributes.get("runtime_role")
    if not isinstance(runtime_role, str) or _ROLE_PATTERN.fullmatch(runtime_role) is None:
        raise RuntimeError("a valid DATABASE_RUNTIME_ROLE is required")
    return f'"{runtime_role}"'


def _create_servers() -> None:
    op.create_table(
        "servers",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(length=100), nullable=False),
        sa.Column("icon_url", sa.Text(), nullable=True),
        sa.Column("created_by_user_id", sa.Uuid(), nullable=False),
        sa.Column("creation_request_id", sa.Uuid(), nullable=False),
        sa.Column("owner_membership_id", sa.Uuid(), nullable=False),
        sa.Column("default_role_id", sa.Uuid(), nullable=False),
        sa.Column("access_version", sa.BigInteger(), server_default=sa.text("1"), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "name = btrim(name) AND length(name) > 0",
            name=op.f("ck_servers_name_normalized"),
        ),
        sa.CheckConstraint("access_version > 0", name=op.f("ck_servers_access_version")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_servers")),
        sa.UniqueConstraint(
            "created_by_user_id",
            "creation_request_id",
            name=op.f("uq_servers_created_by_user_id_creation_request_id"),
        ),
    )
    op.create_index("ix_servers_created_at_id", "servers", ["created_at", "id"])
    op.create_index(
        "ix_servers_name_prefix",
        "servers",
        [sa.literal_column("lower(name)").label("name_lower")],
        postgresql_ops={"name_lower": "text_pattern_ops"},
    )


def _create_memberships() -> None:
    op.create_table(
        "memberships",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("server_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column(
            "joined_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["server_id"],
            ["servers.id"],
            name=op.f("fk_memberships_server_id_servers"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_memberships")),
        sa.UniqueConstraint(
            "server_id",
            "user_id",
            name=op.f("uq_memberships_server_id_user_id"),
        ),
        sa.UniqueConstraint(
            "server_id",
            "id",
            name=op.f("uq_memberships_server_id_id"),
        ),
    )
    op.create_index(
        "ix_memberships_user_joined_at_id",
        "memberships",
        ["user_id", "joined_at", "id"],
    )
    op.create_index(
        "ix_memberships_server_joined_at_id",
        "memberships",
        ["server_id", "joined_at", "id"],
    )


def _create_invitations() -> None:
    op.create_table(
        "invitations",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("server_id", sa.Uuid(), nullable=False),
        sa.Column("created_by_user_id", sa.Uuid(), nullable=False),
        sa.Column("token_hash", sa.LargeBinary(), nullable=False),
        sa.Column("max_uses", sa.Integer(), nullable=True),
        sa.Column("use_count", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "octet_length(token_hash) = 32",
            name=op.f("ck_invitations_hash_length"),
        ),
        sa.CheckConstraint("use_count >= 0", name=op.f("ck_invitations_use_count")),
        sa.CheckConstraint(
            "max_uses IS NULL OR (max_uses > 0 AND max_uses >= use_count)",
            name=op.f("ck_invitations_max_uses"),
        ),
        sa.CheckConstraint(
            "expires_at IS NULL OR expires_at > created_at",
            name=op.f("ck_invitations_expiry"),
        ),
        sa.CheckConstraint(
            "revoked_at IS NULL OR revoked_at >= created_at",
            name=op.f("ck_invitations_revocation"),
        ),
        sa.ForeignKeyConstraint(
            ["server_id"],
            ["servers.id"],
            name=op.f("fk_invitations_server_id_servers"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_invitations")),
        sa.UniqueConstraint("token_hash", name=op.f("uq_invitations_token_hash")),
    )
    op.create_index(
        "ix_invitations_server_created_at_id",
        "invitations",
        ["server_id", "created_at", "id"],
    )


def _create_categories() -> None:
    op.create_table(
        "categories",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("server_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(length=100), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "name = btrim(name) AND length(name) > 0",
            name=op.f("ck_categories_name_normalized"),
        ),
        sa.ForeignKeyConstraint(
            ["server_id"],
            ["servers.id"],
            name=op.f("fk_categories_server_id_servers"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_categories")),
        sa.UniqueConstraint(
            "server_id",
            "id",
            name=op.f("uq_categories_server_id_id"),
        ),
    )
    op.create_index(
        "ix_categories_server_created_at_id",
        "categories",
        ["server_id", "created_at", "id"],
    )


def _create_channels() -> None:
    op.create_table(
        "channels",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("server_id", sa.Uuid(), nullable=False),
        sa.Column("category_id", sa.Uuid(), nullable=True),
        sa.Column("name", sa.String(length=100), nullable=False),
        sa.Column("kind", sa.String(length=8), nullable=False),
        sa.Column("topic", sa.String(length=1024), server_default=sa.text("''"), nullable=False),
        sa.Column("version", sa.BigInteger(), server_default=sa.text("1"), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "name = lower(btrim(name)) AND length(name) > 0",
            name=op.f("ck_channels_name_normalized"),
        ),
        sa.CheckConstraint("kind IN ('text', 'voice')", name=op.f("ck_channels_kind")),
        sa.CheckConstraint("version > 0", name=op.f("ck_channels_version")),
        sa.ForeignKeyConstraint(
            ["server_id", "category_id"],
            ["categories.server_id", "categories.id"],
            name=op.f("fk_channels_category"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["server_id"],
            ["servers.id"],
            name=op.f("fk_channels_server_id_servers"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_channels")),
        sa.UniqueConstraint(
            "server_id",
            "category_id",
            "name",
            name=op.f("uq_channels_server_id_category_id_name"),
            postgresql_nulls_not_distinct=True,
        ),
    )
    op.create_index(
        "ix_channels_server_category_created_at_id",
        "channels",
        ["server_id", "category_id", "created_at", "id"],
    )


def _create_roles() -> None:
    op.create_table(
        "roles",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("server_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(length=100), nullable=False),
        sa.Column("hierarchy_position", sa.Integer(), nullable=False),
        sa.Column("version", sa.BigInteger(), server_default=sa.text("1"), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "name = btrim(name) AND length(name) > 0",
            name=op.f("ck_roles_name_normalized"),
        ),
        sa.CheckConstraint(
            "hierarchy_position >= 0",
            name=op.f("ck_roles_hierarchy_position"),
        ),
        sa.CheckConstraint("version > 0", name=op.f("ck_roles_version")),
        sa.ForeignKeyConstraint(
            ["server_id"],
            ["servers.id"],
            name=op.f("fk_roles_server_id_servers"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_roles")),
        sa.UniqueConstraint("server_id", "id", name=op.f("uq_roles_server_id_id")),
        sa.UniqueConstraint(
            "server_id",
            "hierarchy_position",
            name=op.f("uq_roles_server_id_hierarchy_position"),
        ),
    )


def _create_server_cycles() -> None:
    op.create_foreign_key(
        op.f("fk_servers_owner_membership"),
        "servers",
        "memberships",
        ["id", "owner_membership_id"],
        ["server_id", "id"],
        ondelete="NO ACTION",
        deferrable=True,
        initially="DEFERRED",
    )
    op.create_foreign_key(
        op.f("fk_servers_default_role"),
        "servers",
        "roles",
        ["id", "default_role_id"],
        ["server_id", "id"],
        ondelete="NO ACTION",
        deferrable=True,
        initially="DEFERRED",
    )


def _create_role_permissions() -> None:
    op.create_table(
        "role_permissions",
        sa.Column("role_id", sa.Uuid(), nullable=False),
        sa.Column("permission", sa.String(length=32), nullable=False),
        sa.CheckConstraint(
            "permission IN ('view_channels', 'send_messages', 'connect_voice', 'speak', "
            "'create_invites', 'manage_channels', 'manage_roles', 'ban_members', "
            "'administrator')",
            name=op.f("ck_role_permissions_permission"),
        ),
        sa.ForeignKeyConstraint(
            ["role_id"],
            ["roles.id"],
            name=op.f("fk_role_permissions_role_id_roles"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint(
            "role_id",
            "permission",
            name=op.f("pk_role_permissions"),
        ),
    )


def _create_membership_roles() -> None:
    op.create_table(
        "membership_roles",
        sa.Column("server_id", sa.Uuid(), nullable=False),
        sa.Column("membership_id", sa.Uuid(), nullable=False),
        sa.Column("role_id", sa.Uuid(), nullable=False),
        sa.Column("assigned_by_user_id", sa.Uuid(), nullable=True),
        sa.Column(
            "assigned_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["server_id", "membership_id"],
            ["memberships.server_id", "memberships.id"],
            name=op.f("fk_membership_roles_membership"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["server_id", "role_id"],
            ["roles.server_id", "roles.id"],
            name=op.f("fk_membership_roles_role"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["server_id"],
            ["servers.id"],
            name=op.f("fk_membership_roles_server_id_servers"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint(
            "membership_id",
            "role_id",
            name=op.f("pk_membership_roles"),
        ),
    )
    op.create_index(
        "ix_membership_roles_server_role_membership",
        "membership_roles",
        ["server_id", "role_id", "membership_id"],
    )


def _create_server_bans() -> None:
    op.create_table(
        "server_bans",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("server_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("created_by_user_id", sa.Uuid(), nullable=False),
        sa.Column("request_id", sa.Uuid(), nullable=False),
        sa.Column("reason", sa.String(length=500), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_by_user_id", sa.Uuid(), nullable=True),
        sa.CheckConstraint(
            "(revoked_at IS NULL) = (revoked_by_user_id IS NULL)",
            name=op.f("ck_server_bans_revocation_pair"),
        ),
        sa.CheckConstraint(
            "revoked_at IS NULL OR revoked_at >= created_at",
            name=op.f("ck_server_bans_revocation"),
        ),
        sa.ForeignKeyConstraint(
            ["server_id"],
            ["servers.id"],
            name=op.f("fk_server_bans_server_id_servers"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_server_bans")),
        sa.UniqueConstraint(
            "server_id",
            "created_by_user_id",
            "request_id",
            name=op.f("uq_server_bans_server_actor_request"),
        ),
    )
    op.create_index(
        "uq_server_bans_active_user",
        "server_bans",
        ["server_id", "user_id"],
        unique=True,
        postgresql_where=sa.text("revoked_at IS NULL"),
    )
    op.create_index(
        "ix_server_bans_server_created_at_id",
        "server_bans",
        ["server_id", "created_at", "id"],
    )
    op.create_index(
        "ix_server_bans_revoked_at_id",
        "server_bans",
        ["revoked_at", "id"],
        postgresql_where=sa.text("revoked_at IS NOT NULL"),
    )


def _create_ownership_transfers() -> None:
    op.create_table(
        "ownership_transfers",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("server_id", sa.Uuid(), nullable=False),
        sa.Column("from_user_id", sa.Uuid(), nullable=False),
        sa.Column("to_user_id", sa.Uuid(), nullable=False),
        sa.Column("target_membership_id", sa.Uuid(), nullable=False),
        sa.Column(
            "status",
            sa.String(length=16),
            server_default=sa.text("'pending'"),
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "from_user_id <> to_user_id",
            name=op.f("ck_ownership_transfers_different_users"),
        ),
        sa.CheckConstraint(
            "status IN ('pending', 'accepted', 'rejected', 'cancelled')",
            name=op.f("ck_ownership_transfers_status"),
        ),
        sa.CheckConstraint(
            "(status = 'pending') = (resolved_at IS NULL)",
            name=op.f("ck_ownership_transfers_resolution"),
        ),
        sa.ForeignKeyConstraint(
            ["server_id"],
            ["servers.id"],
            name=op.f("fk_ownership_transfers_server_id_servers"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_ownership_transfers")),
    )
    op.create_index(
        "uq_ownership_transfers_pending_server",
        "ownership_transfers",
        ["server_id"],
        unique=True,
        postgresql_where=sa.text("status = 'pending'"),
    )
    op.create_index(
        "ix_ownership_transfers_server_created_at_id",
        "ownership_transfers",
        ["server_id", "created_at", "id"],
    )
    op.create_index(
        "ix_ownership_transfers_recipient_pending",
        "ownership_transfers",
        ["to_user_id", "created_at", "id"],
        postgresql_where=sa.text("status = 'pending'"),
    )
    op.create_index(
        "ix_ownership_transfers_resolved_at_id",
        "ownership_transfers",
        ["resolved_at", "id"],
        postgresql_where=sa.text("resolved_at IS NOT NULL"),
    )


def _create_channel_deletions() -> None:
    op.create_table(
        "channel_deletions",
        sa.Column("channel_id", sa.Uuid(), nullable=False),
        sa.Column("server_id", sa.Uuid(), nullable=False),
        sa.Column("requested_by_user_id", sa.Uuid(), nullable=True),
        sa.Column("access_version", sa.BigInteger(), nullable=False),
        sa.Column(
            "requested_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("messages_purged_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("notifications_purged_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "access_version > 0",
            name=op.f("ck_channel_deletions_access_version"),
        ),
        sa.CheckConstraint(
            "messages_purged_at IS NULL OR messages_purged_at >= requested_at",
            name=op.f("ck_channel_deletions_messages_purge_time"),
        ),
        sa.CheckConstraint(
            "notifications_purged_at IS NULL OR notifications_purged_at >= requested_at",
            name=op.f("ck_channel_deletions_notifications_purge_time"),
        ),
        sa.ForeignKeyConstraint(
            ["server_id"],
            ["servers.id"],
            name=op.f("fk_channel_deletions_server_id_servers"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("channel_id", name=op.f("pk_channel_deletions")),
    )
    op.create_index(
        "ix_channel_deletions_unfinished",
        "channel_deletions",
        ["requested_at", "channel_id"],
        postgresql_where=sa.text("messages_purged_at IS NULL OR notifications_purged_at IS NULL"),
    )


def _create_community_outbox() -> None:
    op.create_table(
        "community_outbox",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("server_id", sa.Uuid(), nullable=False),
        sa.Column("event_type", sa.String(length=64), nullable=False),
        sa.Column("access_version", sa.BigInteger(), nullable=False),
        sa.Column("payload", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "available_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("published_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("failed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("attempt_count", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("last_error_code", sa.String(length=64), nullable=True),
        sa.CheckConstraint(
            "access_version > 0",
            name=op.f("ck_community_outbox_access_version"),
        ),
        sa.CheckConstraint(
            "jsonb_typeof(payload) = 'object'",
            name=op.f("ck_community_outbox_payload_object"),
        ),
        sa.CheckConstraint(
            "attempt_count >= 0",
            name=op.f("ck_community_outbox_attempt_count"),
        ),
        sa.CheckConstraint(
            "published_at IS NULL OR failed_at IS NULL",
            name=op.f("ck_community_outbox_terminal_state"),
        ),
        sa.CheckConstraint(
            "event_type IN ('servers.membership_changed.v1', "
            "'servers.permissions_changed.v1', 'servers.channel_deleted.v1')",
            name=op.f("ck_community_outbox_event_type"),
        ),
        sa.ForeignKeyConstraint(
            ["server_id"],
            ["servers.id"],
            name=op.f("fk_community_outbox_server_id_servers"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_community_outbox")),
    )
    op.create_index(
        "ix_community_outbox_pending",
        "community_outbox",
        ["available_at", "id"],
        postgresql_where=sa.text("published_at IS NULL AND failed_at IS NULL"),
    )
    op.create_index(
        "ix_community_outbox_published",
        "community_outbox",
        ["published_at", "id"],
        postgresql_where=sa.text("published_at IS NOT NULL"),
    )


def _grant_runtime_privileges() -> None:
    runtime_role = _quoted_runtime_role()
    tables = ", ".join(f"public.{table}" for table in _TABLES)
    op.execute(f"REVOKE ALL PRIVILEGES ON TABLE {tables} FROM {runtime_role}")
    op.execute(f"GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE {tables} TO {runtime_role}")
    op.execute(f"REVOKE ALL PRIVILEGES ON TABLE public.alembic_version FROM {runtime_role}")
    op.execute(f"GRANT SELECT ON TABLE public.alembic_version TO {runtime_role}")


def upgrade() -> None:
    """Create the frozen initial community schema and least-privilege grants."""
    _create_servers()
    _create_memberships()
    _create_invitations()
    _create_categories()
    _create_channels()
    _create_roles()
    _create_server_cycles()
    _create_role_permissions()
    _create_membership_roles()
    _create_server_bans()
    _create_ownership_transfers()
    _create_channel_deletions()
    _create_community_outbox()
    _grant_runtime_privileges()


def downgrade() -> None:
    """Drop the initial community tables in reverse dependency order."""
    runtime_role = _quoted_runtime_role()
    op.execute(f"REVOKE ALL PRIVILEGES ON TABLE public.alembic_version FROM {runtime_role}")
    op.drop_constraint(op.f("fk_servers_default_role"), "servers", type_="foreignkey")
    op.drop_constraint(op.f("fk_servers_owner_membership"), "servers", type_="foreignkey")
    op.drop_table("community_outbox")
    op.drop_table("channel_deletions")
    op.drop_table("ownership_transfers")
    op.drop_table("server_bans")
    op.drop_table("membership_roles")
    op.drop_table("role_permissions")
    op.drop_table("channels")
    op.drop_table("categories")
    op.drop_table("invitations")
    op.drop_table("roles")
    op.drop_table("memberships")
    op.drop_table("servers")
