"""Add empty daily activity tracking, coverage, and a global sign-in time index.

Revision ID: 0006_global_activity_metrics
Revises: 0005_two_factor_authentication
"""

import re

import sqlalchemy as sa

from alembic import context, op

revision = "0006_global_activity_metrics"
down_revision = "0005_two_factor_authentication"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Start coverage at this drained deployment; never infer earlier activity."""
    role = context.config.attributes.get("runtime_role")
    if not isinstance(role, str) or re.fullmatch(r"[a-z_][a-z0-9_]{0,62}", role) is None:
        raise RuntimeError("a valid DATABASE_RUNTIME_ROLE is required")
    op.create_table(
        "user_activity_days",
        sa.Column("day", sa.Date(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.PrimaryKeyConstraint("day", "user_id", name=op.f("pk_user_activity_days")),
    )
    op.create_table(
        "user_activity_coverage",
        sa.Column("id", sa.SmallInteger(), nullable=False),
        sa.Column(
            "started_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_user_activity_coverage")),
        sa.CheckConstraint("id = 1", name=op.f("ck_user_activity_coverage_singleton")),
    )
    op.execute("INSERT INTO user_activity_coverage (id) VALUES (1)")
    op.create_index("ix_sessions_created_at_user", "sessions", ["created_at", "user_id"])
    op.execute(f'REVOKE ALL ON TABLE user_activity_days, user_activity_coverage FROM "{role}"')
    op.execute(f'GRANT SELECT, INSERT ON TABLE user_activity_days TO "{role}"')
    op.execute(f'GRANT SELECT ON TABLE user_activity_coverage TO "{role}"')


def downgrade() -> None:
    """Refuse silent history loss; metrics rollback is a forward-repair operation."""
    raise RuntimeError("Global activity history must be preserved; use forward repair")
