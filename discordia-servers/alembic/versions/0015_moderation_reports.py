"""Store retry-safe moderation reports and their retained review state.

Revision ID: 0015_moderation_reports
Revises: 0014_merge_channel_overrides
"""

import re

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import context, op

revision = "0015_moderation_reports"
down_revision = "0014_merge_channel_overrides"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Add empty report storage without reconstructing unverifiable history."""
    op.create_table(
        "moderation_reports",
        sa.Column("id", postgresql.UUID(), primary_key=True),
        sa.Column(
            "server_id",
            postgresql.UUID(),
            sa.ForeignKey("servers.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("reporter_user_id", postgresql.UUID(), nullable=False),
        sa.Column("request_id", postgresql.UUID(), nullable=False),
        sa.Column("target_type", sa.String(length=7), nullable=False),
        sa.Column("target_user_id", postgresql.UUID(), nullable=False),
        sa.Column("channel_id", postgresql.UUID(), nullable=True),
        sa.Column("message_id", postgresql.UUID(), nullable=True),
        sa.Column("message_created_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("reason", sa.String(length=500), nullable=False),
        sa.Column("status", sa.String(length=9), server_default="pending", nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("resolved_by_user_id", postgresql.UUID(), nullable=True),
        sa.UniqueConstraint(
            "server_id",
            "reporter_user_id",
            "request_id",
            name="uq_moderation_reports_server_reporter_request",
        ),
        sa.CheckConstraint(
            "reporter_user_id <> target_user_id",
            name="different_users",
        ),
        sa.CheckConstraint(
            "reason = btrim(reason) AND length(reason) > 0",
            name="reason_normalized",
        ),
        sa.CheckConstraint(
            "(target_type = 'user' AND channel_id IS NULL AND message_id IS NULL "
            "AND message_created_at IS NULL) OR "
            "(target_type = 'message' AND channel_id IS NOT NULL AND message_id IS NOT NULL "
            "AND message_created_at IS NOT NULL)",
            name="target_shape",
        ),
        sa.CheckConstraint(
            "(status = 'pending' AND resolved_at IS NULL AND resolved_by_user_id IS NULL) OR "
            "(status IN ('reviewed', 'dismissed') AND resolved_at IS NOT NULL "
            "AND resolved_by_user_id IS NOT NULL)",
            name="resolution_state",
        ),
        sa.CheckConstraint(
            "resolved_at IS NULL OR resolved_at >= created_at",
            name="resolution_time",
        ),
    )
    op.create_index(
        "uq_moderation_reports_pending_user",
        "moderation_reports",
        ["server_id", "reporter_user_id", "target_user_id"],
        unique=True,
        postgresql_where=sa.text("status = 'pending' AND target_type = 'user'"),
    )
    op.create_index(
        "uq_moderation_reports_pending_message",
        "moderation_reports",
        ["server_id", "reporter_user_id", "channel_id", "message_id"],
        unique=True,
        postgresql_where=sa.text("status = 'pending' AND target_type = 'message'"),
    )
    op.create_index(
        "ix_moderation_reports_server_status_created_at_id",
        "moderation_reports",
        ["server_id", "status", "created_at", "id"],
    )

    role = context.config.attributes["runtime_role"]
    if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", role):
        raise ValueError("Invalid runtime role")
    op.execute(f'GRANT SELECT, INSERT, UPDATE, DELETE ON moderation_reports TO "{role}"')


def downgrade() -> None:
    """Refuse destructive rollback once any moderation report has been retained."""
    if op.get_bind().scalar(sa.text("SELECT EXISTS (SELECT 1 FROM moderation_reports)")):
        raise RuntimeError("Moderation reports require forward repair")
    op.drop_table("moderation_reports")
