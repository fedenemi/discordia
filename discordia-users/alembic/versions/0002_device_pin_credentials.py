"""Add device-bound PIN credentials and persistent lockout state.

Revision ID: 0002_device_pin_credentials
Revises: 0001_identity_schema
Create Date: 2026-10-20
"""

import re
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import context, op

revision: str = "0002_device_pin_credentials"
down_revision: str | Sequence[str] | None = "0001_identity_schema"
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
    """Create an empty credential table without rewriting existing identity rows."""
    op.create_table(
        "device_pin_credentials",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("credential_hash", sa.LargeBinary(), nullable=False),
        sa.Column("pin_hash", sa.Text(), nullable=False),
        sa.Column("enrolled_security_version", sa.BigInteger(), nullable=False),
        sa.Column("failed_attempts", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("locked_until", sa.DateTime(timezone=True), nullable=True),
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
            "octet_length(credential_hash) = 32",
            name=op.f("ck_device_pin_credentials_hash_length"),
        ),
        sa.CheckConstraint(
            "length(btrim(pin_hash)) > 0",
            name=op.f("ck_device_pin_credentials_pin_hash_nonempty"),
        ),
        sa.CheckConstraint(
            "enrolled_security_version > 0",
            name=op.f("ck_device_pin_credentials_security_version"),
        ),
        sa.CheckConstraint(
            "failed_attempts >= 0 AND failed_attempts <= 5",
            name=op.f("ck_device_pin_credentials_failed_attempts"),
        ),
        sa.CheckConstraint(
            "locked_until IS NULL OR failed_attempts = 5",
            name=op.f("ck_device_pin_credentials_lock_requires_limit"),
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_device_pin_credentials_user_id_users"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_device_pin_credentials")),
        sa.UniqueConstraint(
            "credential_hash",
            name=op.f("uq_device_pin_credentials_hash"),
        ),
    )
    op.create_index(
        "ix_device_pin_credentials_user_created_at_id",
        "device_pin_credentials",
        ["user_id", "created_at", "id"],
    )
    runtime_role = _quoted_runtime_role()
    op.execute(
        "GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "
        f"public.device_pin_credentials TO {runtime_role}"
    )


def downgrade() -> None:
    """Remove all enrolled device credentials and their lockout history."""
    op.drop_table("device_pin_credentials")
