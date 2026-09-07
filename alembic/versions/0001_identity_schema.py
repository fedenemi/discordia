"""Create the initial Users identity schema and runtime grants.

Revision ID: 0001_identity_schema
Revises:
Create Date: 2026-09-06
"""

import re
from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import context, op

revision: str = "0001_identity_schema"
down_revision: str | Sequence[str] | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ROLE_PATTERN = re.compile(r"^[a-z_][a-z0-9_]{0,62}$")
_MUTABLE_TABLES = (
    "public.users",
    "public.profiles",
    "public.sessions",
    "public.password_reset_tokens",
    "public.identity_outbox",
)


def _quoted_runtime_role() -> str:
    """Return the validated and quoted role supplied by the migration process."""
    runtime_role = context.config.attributes.get("runtime_role")
    if not isinstance(runtime_role, str) or _ROLE_PATTERN.fullmatch(runtime_role) is None:
        raise RuntimeError("a valid DATABASE_RUNTIME_ROLE is required")
    return f'"{runtime_role}"'


def _create_users() -> None:
    op.create_table(
        "users",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("email", sa.String(length=254), nullable=False),
        sa.Column("password_hash", sa.Text(), nullable=False),
        sa.Column(
            "status", sa.String(length=16), server_default=sa.text("'active'"), nullable=False
        ),
        sa.Column("is_staff", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("security_version", sa.BigInteger(), server_default=sa.text("1"), nullable=False),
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
            "email = lower(btrim(email)) AND length(email) > 0",
            name=op.f("ck_users_email_normalized"),
        ),
        sa.CheckConstraint(
            "length(btrim(password_hash)) > 0",
            name=op.f("ck_users_password_hash_nonempty"),
        ),
        sa.CheckConstraint(
            "status IN ('active', 'suspended')",
            name=op.f("ck_users_status"),
        ),
        sa.CheckConstraint("security_version > 0", name=op.f("ck_users_security_version")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_users")),
        sa.UniqueConstraint("email", name=op.f("uq_users_email")),
    )
    op.create_index("ix_users_created_at_id", "users", ["created_at", "id"])
    op.create_index(
        "ix_users_status_created_at_id",
        "users",
        ["status", "created_at", "id"],
    )
    op.create_index(
        "ix_users_email_prefix",
        "users",
        ["email"],
        postgresql_ops={"email": "text_pattern_ops"},
    )


def _create_profiles() -> None:
    op.create_table(
        "profiles",
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("display_name", sa.String(length=100), nullable=False),
        sa.Column("avatar_url", sa.Text(), nullable=True),
        sa.Column("bio", sa.String(length=500), server_default=sa.text("''"), nullable=False),
        sa.Column("version", sa.BigInteger(), server_default=sa.text("1"), nullable=False),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "length(btrim(display_name)) > 0",
            name=op.f("ck_profiles_display_name_nonempty"),
        ),
        sa.CheckConstraint("version > 0", name=op.f("ck_profiles_version")),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_profiles_user_id_users"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("user_id", name=op.f("pk_profiles")),
    )
    op.create_index(
        "ix_profiles_display_name_prefix",
        "profiles",
        [sa.literal_column("lower(display_name)").label("display_name_lower")],
        postgresql_ops={"display_name_lower": "text_pattern_ops"},
    )


def _create_sessions() -> None:
    op.create_table(
        "sessions",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("refresh_token_hash", sa.LargeBinary(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("refreshed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revocation_reason", sa.String(length=32), nullable=True),
        sa.CheckConstraint(
            "octet_length(refresh_token_hash) = 32",
            name=op.f("ck_sessions_hash_length"),
        ),
        sa.CheckConstraint(
            "expires_at > created_at AND expires_at <= created_at + interval '7 days'",
            name=op.f("ck_sessions_expiry"),
        ),
        sa.CheckConstraint(
            "(revoked_at IS NULL) = (revocation_reason IS NULL)",
            name=op.f("ck_sessions_revocation_pair"),
        ),
        sa.CheckConstraint(
            "revocation_reason IN ('logout', 'suspension', 'password_reset', 'staff_change')",
            name=op.f("ck_sessions_revocation_reason"),
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_sessions_user_id_users"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_sessions")),
        sa.UniqueConstraint(
            "refresh_token_hash",
            name=op.f("uq_sessions_refresh_token_hash"),
        ),
    )
    op.create_index(
        "ix_sessions_user_created_at_id",
        "sessions",
        ["user_id", "created_at", "id"],
    )
    op.create_index("ix_sessions_expires_at_id", "sessions", ["expires_at", "id"])


def _create_password_reset_tokens() -> None:
    op.create_table(
        "password_reset_tokens",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("token_hash", sa.LargeBinary(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "expires_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now() + interval '1 hour'"),
            nullable=False,
        ),
        sa.Column("consumed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "octet_length(token_hash) = 32",
            name=op.f("ck_password_reset_tokens_hash_length"),
        ),
        sa.CheckConstraint(
            "expires_at > created_at AND expires_at <= created_at + interval '1 hour'",
            name=op.f("ck_password_reset_tokens_expiry"),
        ),
        sa.CheckConstraint(
            "consumed_at IS NULL OR revoked_at IS NULL",
            name=op.f("ck_password_reset_tokens_terminal_state"),
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_password_reset_tokens_user_id_users"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_password_reset_tokens")),
        sa.UniqueConstraint(
            "token_hash",
            name=op.f("uq_password_reset_tokens_token_hash"),
        ),
    )
    op.create_index(
        "uq_password_reset_tokens_outstanding_user",
        "password_reset_tokens",
        ["user_id"],
        unique=True,
        postgresql_where=sa.text("consumed_at IS NULL AND revoked_at IS NULL"),
    )
    op.create_index(
        "ix_password_reset_tokens_user_created_at_id",
        "password_reset_tokens",
        ["user_id", "created_at", "id"],
    )
    op.create_index(
        "ix_password_reset_tokens_expires_at_id",
        "password_reset_tokens",
        ["expires_at", "id"],
    )


def _create_account_actions() -> None:
    op.create_table(
        "account_actions",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("actor_user_id", sa.Uuid(), nullable=True),
        sa.Column("origin", sa.String(length=16), nullable=False),
        sa.Column("action", sa.String(length=32), nullable=False),
        sa.Column("security_version", sa.BigInteger(), nullable=False),
        sa.Column("reason", sa.String(length=500), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "origin IN ('staff', 'bootstrap')",
            name=op.f("ck_account_actions_origin"),
        ),
        sa.CheckConstraint(
            "origin <> 'staff' OR actor_user_id IS NOT NULL",
            name=op.f("ck_account_actions_staff_actor"),
        ),
        sa.CheckConstraint(
            "action IN ('suspended', 'reactivated', 'staff_granted', 'staff_revoked')",
            name=op.f("ck_account_actions_action"),
        ),
        sa.CheckConstraint(
            "security_version > 0",
            name=op.f("ck_account_actions_security_version"),
        ),
        sa.ForeignKeyConstraint(
            ["actor_user_id"],
            ["users.id"],
            name=op.f("fk_account_actions_actor_user_id_users"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_account_actions_user_id_users"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_account_actions")),
        sa.UniqueConstraint(
            "user_id",
            "security_version",
            name=op.f("uq_account_actions_user_security_version"),
        ),
    )
    op.create_index(
        "ix_account_actions_user_created_at_id",
        "account_actions",
        ["user_id", "created_at", "id"],
    )


def _create_identity_outbox() -> None:
    op.create_table(
        "identity_outbox",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("event_type", sa.String(length=64), nullable=False),
        sa.Column("payload", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("encrypted_payload", sa.LargeBinary(), nullable=True),
        sa.Column("encryption_key_id", sa.String(length=64), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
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
            "jsonb_typeof(payload) = 'object'",
            name=op.f("ck_identity_outbox_payload_object"),
        ),
        sa.CheckConstraint(
            "attempt_count >= 0",
            name=op.f("ck_identity_outbox_attempt_count"),
        ),
        sa.CheckConstraint(
            "(encrypted_payload IS NULL) = (encryption_key_id IS NULL)",
            name=op.f("ck_identity_outbox_encryption_pair"),
        ),
        sa.CheckConstraint(
            "published_at IS NULL OR failed_at IS NULL",
            name=op.f("ck_identity_outbox_terminal_state"),
        ),
        sa.CheckConstraint(
            "event_type IN ('users.account_security_changed.v1', "
            "'users.session_revoked.v1', 'users.password_recovery_requested.v1')",
            name=op.f("ck_identity_outbox_event_type"),
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_identity_outbox_user_id_users"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_identity_outbox")),
    )
    op.create_index(
        "ix_identity_outbox_pending",
        "identity_outbox",
        ["available_at", "id"],
        postgresql_where=sa.text("published_at IS NULL AND failed_at IS NULL"),
    )
    op.create_index(
        "ix_identity_outbox_published",
        "identity_outbox",
        ["published_at", "id"],
        postgresql_where=sa.text("published_at IS NOT NULL"),
    )
    op.create_index(
        "ix_identity_outbox_expires",
        "identity_outbox",
        ["expires_at", "id"],
        postgresql_where=sa.text("expires_at IS NOT NULL"),
    )


def _grant_runtime_privileges() -> None:
    runtime_role = _quoted_runtime_role()
    mutable_tables = ", ".join(_MUTABLE_TABLES)
    all_tables = f"{mutable_tables}, public.account_actions"

    op.execute(f"REVOKE ALL PRIVILEGES ON TABLE {all_tables} FROM {runtime_role}")
    op.execute(f"GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE {mutable_tables} TO {runtime_role}")
    op.execute(f"GRANT SELECT, INSERT ON TABLE public.account_actions TO {runtime_role}")
    op.execute(f"REVOKE ALL PRIVILEGES ON TABLE public.alembic_version FROM {runtime_role}")
    op.execute(f"GRANT SELECT ON TABLE public.alembic_version TO {runtime_role}")


def upgrade() -> None:
    """Create the immutable initial identity schema and least-privilege grants."""
    _create_users()
    _create_profiles()
    _create_sessions()
    _create_password_reset_tokens()
    _create_account_actions()
    _create_identity_outbox()
    _grant_runtime_privileges()


def downgrade() -> None:
    """Drop the initial identity tables in reverse dependency order."""
    runtime_role = _quoted_runtime_role()
    op.execute(f"REVOKE ALL PRIVILEGES ON TABLE public.alembic_version FROM {runtime_role}")
    op.drop_table("identity_outbox")
    op.drop_table("account_actions")
    op.drop_table("password_reset_tokens")
    op.drop_table("sessions")
    op.drop_table("profiles")
    op.drop_table("users")
