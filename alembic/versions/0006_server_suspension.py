"""Add server suspension state and the access-change event contract.

Revision ID: 0006_server_suspension
Revises: 0005_category_name_uniqueness
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0006_server_suspension"
down_revision: str | Sequence[str] | None = "0005_category_name_uniqueness"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_PREVIOUS_EVENT_TYPE_CHECK = (
    "event_type IN ('servers.membership_changed.v1', "
    "'servers.permissions_changed.v1', 'servers.channel_deleted.v1')"
)
_EVENT_TYPE_CHECK = (
    "event_type IN ('servers.membership_changed.v1', "
    "'servers.permissions_changed.v1', 'servers.channel_deleted.v1', "
    "'servers.access_changed.v1')"
)
_SUSPENSION_CHECK = (
    "(suspended_at IS NULL) = (suspended_by_user_id IS NULL) "
    "AND (suspended_at IS NOT NULL OR suspension_reason IS NULL)"
)


def upgrade() -> None:
    """Store the active suspension audit record without removing community content."""
    op.add_column(
        "servers",
        sa.Column("suspended_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "servers",
        sa.Column("suspended_by_user_id", sa.Uuid(), nullable=True),
    )
    op.add_column(
        "servers",
        sa.Column("suspension_reason", sa.String(length=500), nullable=True),
    )
    op.create_check_constraint(
        op.f("ck_servers_suspension_pair"),
        "servers",
        _SUSPENSION_CHECK,
    )
    op.create_index(
        "ix_servers_suspended",
        "servers",
        ["suspended_at", "id"],
        postgresql_where=sa.text("suspended_at IS NOT NULL"),
    )

    op.drop_constraint(
        op.f("ck_community_outbox_event_type"),
        "community_outbox",
        type_="check",
    )
    op.create_check_constraint(
        op.f("ck_community_outbox_event_type"),
        "community_outbox",
        _EVENT_TYPE_CHECK,
    )


def downgrade() -> None:
    """Refuse to discard active suspension state or retained access events."""
    op.execute(
        """
        DO $$
        BEGIN
            IF EXISTS (SELECT 1 FROM servers WHERE suspended_at IS NOT NULL) THEN
                RAISE EXCEPTION 'cannot downgrade while a server is suspended';
            END IF;
            IF EXISTS (
                SELECT 1
                FROM community_outbox
                WHERE event_type = 'servers.access_changed.v1'
            ) THEN
                RAISE EXCEPTION 'cannot downgrade while access-change events are retained';
            END IF;
        END
        $$;
        """
    )
    op.drop_constraint(
        op.f("ck_community_outbox_event_type"),
        "community_outbox",
        type_="check",
    )
    op.create_check_constraint(
        op.f("ck_community_outbox_event_type"),
        "community_outbox",
        _PREVIOUS_EVENT_TYPE_CHECK,
    )
    op.drop_index("ix_servers_suspended", "servers")
    op.drop_constraint(op.f("ck_servers_suspension_pair"), "servers", type_="check")
    op.drop_column("servers", "suspension_reason")
    op.drop_column("servers", "suspended_by_user_id")
    op.drop_column("servers", "suspended_at")
