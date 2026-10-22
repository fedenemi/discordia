"""Add TOTP configurations, recovery codes, and password-login challenges.

Revision ID: 0005_two_factor_authentication
Revises: 0004_merge_pin_identity_heads
Create Date: 2026-10-22
"""

import re
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import context, op

revision: str = "0005_two_factor_authentication"
down_revision: str | Sequence[str] | None = "0004_merge_pin_identity_heads"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ROLE_PATTERN = re.compile(r"^[a-z_][a-z0-9_]{0,62}$")


def _quoted_runtime_role() -> str:
    """Return the validated and quoted role supplied by the migration process."""
    runtime_role = context.config.attributes.get("runtime_role")
    if not isinstance(runtime_role, str) or _ROLE_PATTERN.fullmatch(runtime_role) is None:
        raise RuntimeError("a valid DATABASE_RUNTIME_ROLE is required")
    return f'"{runtime_role}"'


def upgrade() -> None:
    """Create empty additive tables without rewriting existing identity rows."""
    _create_configurations()
    _create_recovery_codes()
    _create_challenges()
    runtime_role = _quoted_runtime_role()
    for table in (
        "two_factor_configurations",
        "two_factor_recovery_codes",
        "two_factor_challenges",
    ):
        op.execute(
            f"GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.{table} TO {runtime_role}"
        )


def _create_configurations() -> None:
    op.create_table(
        "two_factor_configurations",
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("totp_secret_ciphertext", sa.LargeBinary(), nullable=False),
        sa.Column("encryption_key_id", sa.String(length=64), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("pending_expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("confirmed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_totp_counter", sa.BigInteger(), nullable=True),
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
            "octet_length(totp_secret_ciphertext) >= 29",
            name=op.f("ck_two_factor_configurations_ciphertext_minimum_length"),
        ),
        sa.CheckConstraint(
            "length(btrim(encryption_key_id)) > 0",
            name=op.f("ck_two_factor_configurations_key_id_nonempty"),
        ),
        sa.CheckConstraint(
            "(status = 'pending' AND pending_expires_at IS NOT NULL "
            "AND confirmed_at IS NULL AND last_totp_counter IS NULL) OR "
            "(status = 'active' AND pending_expires_at IS NULL "
            "AND confirmed_at IS NOT NULL AND last_totp_counter IS NOT NULL)",
            name=op.f("ck_two_factor_configurations_lifecycle"),
        ),
        sa.CheckConstraint(
            "status IN ('pending', 'active')",
            name=op.f("ck_two_factor_configurations_status"),
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_two_factor_configurations_user_id_users"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("user_id", name=op.f("pk_two_factor_configurations")),
    )


def _create_recovery_codes() -> None:
    op.create_table(
        "two_factor_recovery_codes",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("code_hash", sa.LargeBinary(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("consumed_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "octet_length(code_hash) = 32",
            name=op.f("ck_two_factor_recovery_codes_hash_length"),
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_two_factor_recovery_codes_user_id_users"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_two_factor_recovery_codes")),
        sa.UniqueConstraint(
            "user_id",
            "code_hash",
            name=op.f("uq_two_factor_recovery_code_hash"),
        ),
    )
    op.create_index(
        "ix_two_factor_recovery_codes_user_consumed_id",
        "two_factor_recovery_codes",
        ["user_id", "consumed_at", "id"],
    )


def _create_challenges() -> None:
    op.create_table(
        "two_factor_challenges",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("challenge_hash", sa.LargeBinary(), nullable=False),
        sa.Column("authenticated_security_version", sa.BigInteger(), nullable=False),
        sa.Column("refresh_token_delivery", sa.String(length=8), nullable=False),
        sa.Column("failed_attempts", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("consumed_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "expires_at > created_at AND expires_at <= created_at + interval '5 minutes'",
            name=op.f("ck_two_factor_challenges_expiry"),
        ),
        sa.CheckConstraint(
            "failed_attempts >= 0 AND failed_attempts <= 5",
            name=op.f("ck_two_factor_challenges_failed_attempts"),
        ),
        sa.CheckConstraint(
            "octet_length(challenge_hash) = 32",
            name=op.f("ck_two_factor_challenges_hash_length"),
        ),
        sa.CheckConstraint(
            "authenticated_security_version > 0",
            name=op.f("ck_two_factor_challenges_security_version"),
        ),
        sa.CheckConstraint(
            "refresh_token_delivery IN ('cookie', 'body')",
            name=op.f("ck_two_factor_challenges_refresh_token_delivery"),
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_two_factor_challenges_user_id_users"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_two_factor_challenges")),
        sa.UniqueConstraint(
            "challenge_hash",
            name=op.f("uq_two_factor_challenges_hash"),
        ),
    )
    op.create_index(
        "ix_two_factor_challenges_user_created_at_id",
        "two_factor_challenges",
        ["user_id", "created_at", "id"],
    )
    op.create_index(
        "ix_two_factor_challenges_expires_at_id",
        "two_factor_challenges",
        ["expires_at", "id"],
    )


def downgrade() -> None:
    """Remove all 2FA state, including active seeds and unused recovery codes."""
    op.drop_table("two_factor_challenges")
    op.drop_table("two_factor_recovery_codes")
    op.drop_table("two_factor_configurations")
