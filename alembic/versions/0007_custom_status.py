"""Add optional user-authored status without changing existing profiles.

Revision ID: 0007_custom_status
Revises: 0006_global_activity_metrics
"""

import sqlalchemy as sa

from alembic import op

revision = "0007_custom_status"
down_revision = "0006_global_activity_metrics"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Empty is absence; the default also supports older writers during rollout."""
    op.add_column(
        "profiles", sa.Column("custom_status", sa.String(64), nullable=False, server_default="")
    )


def downgrade() -> None:
    """Remove only status after rolling back readers; stored statuses are lost."""
    op.drop_column("profiles", "custom_status")
