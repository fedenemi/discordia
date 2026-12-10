"""Retain staff-declared incidents independently from health probes.

Revision ID: 0009_platform_incidents
Revises: 0008_activity_preference
"""

import re

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import context, op

revision = "0009_platform_incidents"
down_revision = "0008_activity_preference"
branch_labels = None
depends_on = None


def upgrade() -> None:
    role = context.config.attributes.get("runtime_role")
    if not isinstance(role, str) or re.fullmatch(r"[a-z_][a-z0-9_]{0,62}", role) is None:
        raise RuntimeError("a valid DATABASE_RUNTIME_ROLE is required")
    op.create_table(
        "platform_incidents",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("title", sa.String(120), nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column("kind", sa.String(16), nullable=False),
        sa.Column("services", postgresql.ARRAY(sa.String()), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("resolved_by", sa.Uuid(), nullable=True),
        sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_platform_incidents")),
        sa.ForeignKeyConstraint(["created_by"], ["users.id"], ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["resolved_by"], ["users.id"], ondelete="RESTRICT"),
        sa.CheckConstraint(
            "kind IN ('degraded', 'maintenance')", name=op.f("ck_platform_incidents_kind")
        ),
        sa.CheckConstraint(
            "length(btrim(title)) BETWEEN 1 AND 120", name=op.f("ck_platform_incidents_title")
        ),
        sa.CheckConstraint(
            "length(btrim(description)) BETWEEN 1 AND 2000",
            name=op.f("ck_platform_incidents_description"),
        ),
        sa.CheckConstraint(
            "cardinality(services) BETWEEN 1 AND 5 AND services <@ "
            "ARRAY['gateway','users','servers','communications','notifications']::varchar[]",
            name=op.f("ck_platform_incidents_services"),
        ),
        sa.CheckConstraint(
            "(resolved_at IS NULL) = (resolved_by IS NULL) AND "
            "(resolved_at IS NULL OR resolved_at >= created_at)",
            name=op.f("ck_platform_incidents_resolution"),
        ),
    )
    op.create_index(
        "ix_platform_incidents_active",
        "platform_incidents",
        ["id"],
        postgresql_where=sa.text("resolved_at IS NULL"),
    )
    op.execute(f'REVOKE ALL ON TABLE platform_incidents FROM "{role}"')
    op.execute(f'GRANT SELECT, INSERT, UPDATE ON TABLE platform_incidents TO "{role}"')


def downgrade() -> None:
    """Never drop real announcements or their retained accountability history."""
    if op.get_bind().execute(sa.text("SELECT EXISTS (SELECT 1 FROM platform_incidents)")).scalar():
        raise RuntimeError("Retained platform incidents require forward repair")
    op.drop_table("platform_incidents")
