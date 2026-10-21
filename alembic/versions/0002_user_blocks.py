"""Add durable directed user blocks and least-privilege runtime grants.

Revision ID: 0002_user_blocks
Revises: 0001_identity_schema
Create Date: 2026-10-19
"""

import re
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import context, op

revision: str = "0002_user_blocks"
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
    """Create an empty relation table without rewriting existing user rows."""
    op.create_table(
        "user_blocks",
        sa.Column("blocker_user_id", sa.Uuid(), nullable=False),
        sa.Column("blocked_user_id", sa.Uuid(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "blocker_user_id <> blocked_user_id",
            name=op.f("ck_user_blocks_distinct_users"),
        ),
        sa.ForeignKeyConstraint(
            ["blocker_user_id"],
            ["users.id"],
            name=op.f("fk_user_blocks_blocker_user_id_users"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["blocked_user_id"],
            ["users.id"],
            name=op.f("fk_user_blocks_blocked_user_id_users"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint(
            "blocker_user_id",
            "blocked_user_id",
            name=op.f("pk_user_blocks"),
        ),
    )
    op.create_index(
        "ix_user_blocks_blocker_created_at_blocked",
        "user_blocks",
        ["blocker_user_id", sa.text("created_at DESC"), sa.text("blocked_user_id DESC")],
    )

    runtime_role = _quoted_runtime_role()
    op.execute(f"REVOKE ALL PRIVILEGES ON TABLE public.user_blocks FROM {runtime_role}")
    op.execute(f"GRANT SELECT, INSERT, DELETE ON TABLE public.user_blocks TO {runtime_role}")


def downgrade() -> None:
    """Drop all persisted block relations; this data loss cannot be reversed."""
    runtime_role = _quoted_runtime_role()
    op.execute(f"REVOKE ALL PRIVILEGES ON TABLE public.user_blocks FROM {runtime_role}")
    op.drop_table("user_blocks")
