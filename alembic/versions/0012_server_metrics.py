"""Retain first joins and immutable server metric coverage.

Revision ID: 0012_server_metrics
Revises: 0011_add_reactions
"""

import re

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import context, op

revision = "0012_server_metrics"
down_revision = "0011_add_reactions"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Seed known prior members without publishing historical estimates.

    Outbox removal records also suppress a future rejoin when no dated join
    survives. Set-based seeding avoids loading the membership history in Python.
    Runtime receives no coverage writes and cannot update a first-join timestamp.
    """
    op.create_table(
        "server_first_joins",
        sa.Column(
            "server_id",
            postgresql.UUID(),
            sa.ForeignKey("servers.id", ondelete="RESTRICT"),
            primary_key=True,
        ),
        sa.Column("user_id", postgresql.UUID(), primary_key=True),
        sa.Column("joined_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index(
        "ix_server_first_joins_server_joined", "server_first_joins", ["server_id", "joined_at"]
    )
    op.create_table(
        "server_metrics_state",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("id = 1", name="singleton"),
    )
    op.execute("INSERT INTO server_metrics_state VALUES (1, clock_timestamp())")
    op.execute("""
        INSERT INTO server_first_joins (server_id, user_id, joined_at)
        SELECT server_id, user_id, min(joined_at) FROM (
          SELECT server_id, user_id, joined_at FROM memberships
          UNION ALL
          SELECT server_id, (payload->>'user_id')::uuid,
            CASE WHEN (payload->>'present')::boolean
              THEN (payload->>'changed_at')::timestamptz ELSE NULL END
          FROM community_outbox WHERE event_type = 'servers.membership_changed.v1'
        ) AS known GROUP BY server_id, user_id
    """)
    role = context.config.attributes["runtime_role"]
    if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", role):
        raise ValueError("Invalid runtime role")
    op.execute(f'GRANT SELECT, INSERT, DELETE ON server_first_joins TO "{role}"')
    op.execute(f'GRANT SELECT ON server_metrics_state TO "{role}"')


def downgrade() -> None:
    """Allow unused schema rollback; refuse loss of first joins recorded after cutover."""
    if op.get_bind().scalar(
        sa.text(
            "SELECT EXISTS (SELECT 1 FROM server_first_joins WHERE joined_at >= "
            "(SELECT started_at FROM server_metrics_state WHERE id = 1))"
        )
    ):
        raise RuntimeError("Server metric history requires forward repair")
    op.drop_table("server_first_joins")
    op.drop_table("server_metrics_state")
