"""Persist stable category and per-group channel positions.

Revision ID: 0009_channel_ordering
Revises: 0008_server_deletion
Create Date: 2026-10-14
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0009_channel_ordering"
down_revision: str | Sequence[str] | None = "0008_server_deletion"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_CATEGORY_POSITION_CONSTRAINT = "uq_categories_server_id_position"
_CHANNEL_POSITION_CONSTRAINT = "uq_channels_server_id_category_id_position"


def upgrade() -> None:
    """Backfill deterministic positions before making ordering mandatory.

    Existing rows retain their prior creation-time order. Channels are ranked
    independently inside General or their stored category, so the migration
    neither creates a General row nor changes any channel placement.
    """
    op.add_column(
        "servers",
        sa.Column("order_version", sa.BigInteger(), server_default=sa.text("1"), nullable=False),
    )
    op.create_check_constraint(op.f("ck_servers_order_version"), "servers", "order_version > 0")
    op.add_column("categories", sa.Column("position", sa.Integer(), nullable=True))
    op.add_column("channels", sa.Column("position", sa.Integer(), nullable=True))

    op.execute(
        """
        WITH ranked AS (
            SELECT id, row_number() OVER (
                PARTITION BY server_id ORDER BY created_at, id
            ) - 1 AS position
            FROM categories
        )
        UPDATE categories
        SET position = ranked.position
        FROM ranked
        WHERE categories.id = ranked.id
        """
    )
    op.execute(
        """
        WITH ranked AS (
            SELECT id, row_number() OVER (
                PARTITION BY server_id, category_id ORDER BY created_at, id
            ) - 1 AS position
            FROM channels
        )
        UPDATE channels
        SET position = ranked.position
        FROM ranked
        WHERE channels.id = ranked.id
        """
    )

    op.alter_column("categories", "position", existing_type=sa.Integer(), nullable=False)
    op.alter_column("channels", "position", existing_type=sa.Integer(), nullable=False)
    op.create_check_constraint(op.f("ck_categories_position"), "categories", "position >= 0")
    op.create_check_constraint(op.f("ck_channels_position"), "channels", "position >= 0")
    op.create_unique_constraint(
        _CATEGORY_POSITION_CONSTRAINT,
        "categories",
        ["server_id", "position"],
        deferrable=True,
        initially="DEFERRED",
    )
    op.create_unique_constraint(
        _CHANNEL_POSITION_CONSTRAINT,
        "channels",
        ["server_id", "category_id", "position"],
        deferrable=True,
        initially="DEFERRED",
        postgresql_nulls_not_distinct=True,
    )


def downgrade() -> None:
    """Remove ordering metadata without deleting categories or channels."""
    op.drop_constraint(_CHANNEL_POSITION_CONSTRAINT, "channels", type_="unique")
    op.drop_constraint(op.f("ck_channels_position"), "channels", type_="check")
    op.drop_column("channels", "position")
    op.drop_constraint(_CATEGORY_POSITION_CONSTRAINT, "categories", type_="unique")
    op.drop_constraint(op.f("ck_categories_position"), "categories", type_="check")
    op.drop_column("categories", "position")
    op.drop_constraint(op.f("ck_servers_order_version"), "servers", type_="check")
    op.drop_column("servers", "order_version")
