"""Seed truthful membership snapshots without reconstructing earlier history.

Revision ID: 0013_member_growth
Revises: 0012_server_metrics
"""

import re

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import context, op

revision = "0013_member_growth"
down_revision = "0012_server_metrics"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Fence membership writes while seeding actual counts, including each owner.

    Old writers must be drained before rollout: the lock protects migration's
    snapshot, but an old binary cannot maintain it after this transaction ends.
    Coverage belongs to migration, independently of DIS-87's first-join cutover.
    """
    op.execute("LOCK TABLE servers, memberships IN SHARE MODE")
    op.add_column(
        "server_metrics_state",
        sa.Column("membership_started_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.execute("UPDATE server_metrics_state SET membership_started_at = clock_timestamp()")
    op.alter_column("server_metrics_state", "membership_started_at", nullable=False)
    op.create_table(
        "server_membership_days",
        sa.Column(
            "server_id",
            postgresql.UUID(),
            sa.ForeignKey("servers.id", ondelete="RESTRICT"),
            primary_key=True,
        ),
        sa.Column("day", sa.Date(), primary_key=True),
        sa.Column("member_count", sa.BigInteger(), nullable=False),
        sa.CheckConstraint("member_count >= 0", name="nonnegative"),
    )
    op.execute("""
        INSERT INTO server_membership_days (server_id, day, member_count)
        SELECT s.id, (state.membership_started_at AT TIME ZONE 'UTC')::date, count(m.id)
        FROM servers s CROSS JOIN server_metrics_state state
        LEFT JOIN memberships m ON m.server_id = s.id
        WHERE s.deleted_at IS NULL
        GROUP BY s.id, state.membership_started_at
    """)
    role = context.config.attributes["runtime_role"]
    if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", role):
        raise ValueError("Invalid runtime role")
    op.execute(f'GRANT SELECT, INSERT, UPDATE, DELETE ON server_membership_days TO "{role}"')


def downgrade() -> None:
    """Refuse to erase retained snapshots; presentation rollback keeps this schema."""
    if op.get_bind().scalar(sa.text("SELECT EXISTS (SELECT 1 FROM server_membership_days)")):
        raise RuntimeError("Membership history requires forward repair")
    op.drop_table("server_membership_days")
    op.drop_column("server_metrics_state", "membership_started_at")
