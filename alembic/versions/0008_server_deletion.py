"""Add terminal administrative server deletion state and event vocabulary.

Revision ID: 0008_server_deletion
Revises: 0007_member_mutes
Create Date: 2026-10-11
"""

import re
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import context, op

revision: str = "0008_server_deletion"
down_revision: str | Sequence[str] | None = "0007_member_mutes"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ROLE_PATTERN = re.compile(r"^[a-z_][a-z0-9_]{0,62}$")
_PREVIOUS_EVENT_TYPE_CHECK = (
    "event_type IN ('servers.membership_changed.v1', "
    "'servers.permissions_changed.v1', 'servers.channel_deleted.v1', "
    "'servers.access_changed.v1')"
)
_EVENT_TYPE_CHECK = (
    "event_type IN ('servers.membership_changed.v1', "
    "'servers.permissions_changed.v1', 'servers.channel_deleted.v1', "
    "'servers.access_changed.v1', 'servers.server_deleted.v1')"
)
_DELETION_STATE_CHECK = (
    "(deleted_at IS NULL AND deleted_by_user_id IS NULL "
    "AND owner_membership_id IS NOT NULL AND default_role_id IS NOT NULL) OR "
    "(deleted_at IS NOT NULL AND deleted_by_user_id IS NOT NULL "
    "AND owner_membership_id IS NULL AND default_role_id IS NULL)"
)


def _quoted_runtime_role() -> str:
    """Return the validated runtime role supplied by the migration process."""
    runtime_role = context.config.attributes.get("runtime_role")
    if not isinstance(runtime_role, str) or _ROLE_PATTERN.fullmatch(runtime_role) is None:
        raise RuntimeError("a valid DATABASE_RUNTIME_ROLE is required")
    return f'"{runtime_role}"'


def upgrade() -> None:
    """Add a terminal root state, retained operation, and stable deletion event."""
    op.add_column("servers", sa.Column("deleted_at", sa.DateTime(timezone=True)))
    op.add_column("servers", sa.Column("deleted_by_user_id", sa.Uuid()))
    op.alter_column("servers", "owner_membership_id", nullable=True)
    op.alter_column("servers", "default_role_id", nullable=True)
    op.create_check_constraint(op.f("ck_servers_deletion_state"), "servers", _DELETION_STATE_CHECK)
    op.create_index(
        "ix_servers_deleted",
        "servers",
        ["deleted_at", "id"],
        postgresql_where=sa.text("deleted_at IS NOT NULL"),
    )

    op.create_table(
        "server_deletions",
        sa.Column("server_id", sa.Uuid(), nullable=False),
        sa.Column("deletion_event_id", sa.Uuid(), nullable=False),
        sa.Column("server_name", sa.String(length=100), nullable=False),
        sa.Column("requested_by_user_id", sa.Uuid(), nullable=False),
        sa.Column("access_version", sa.BigInteger(), nullable=False),
        sa.Column("requested_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("communications_acknowledged_at", sa.DateTime(timezone=True)),
        sa.Column("notifications_acknowledged_at", sa.DateTime(timezone=True)),
        sa.Column("completed_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint("access_version > 0", name=op.f("ck_server_deletions_access_version")),
        sa.CheckConstraint(
            "communications_acknowledged_at IS NULL "
            "OR communications_acknowledged_at >= requested_at",
            name=op.f("ck_server_deletions_communications_acknowledgement_time"),
        ),
        sa.CheckConstraint(
            "notifications_acknowledged_at IS NULL "
            "OR notifications_acknowledged_at >= requested_at",
            name=op.f("ck_server_deletions_notifications_acknowledgement_time"),
        ),
        sa.CheckConstraint(
            "(completed_at IS NOT NULL) = "
            "(communications_acknowledged_at IS NOT NULL "
            "AND notifications_acknowledged_at IS NOT NULL) "
            "AND (completed_at IS NULL OR "
            "(completed_at >= communications_acknowledged_at "
            "AND completed_at >= notifications_acknowledged_at))",
            name=op.f("ck_server_deletions_completion_state"),
        ),
        sa.ForeignKeyConstraint(
            ["server_id"],
            ["servers.id"],
            name=op.f("fk_server_deletions_server_id_servers"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("server_id", name=op.f("pk_server_deletions")),
        sa.UniqueConstraint("deletion_event_id", name=op.f("uq_server_deletions_event_id")),
    )
    op.create_index(
        "ix_server_deletions_unfinished",
        "server_deletions",
        ["requested_at", "server_id"],
        postgresql_where=sa.text("completed_at IS NULL"),
    )

    op.drop_constraint(op.f("ck_community_outbox_event_type"), "community_outbox", type_="check")
    op.create_check_constraint(
        op.f("ck_community_outbox_event_type"), "community_outbox", _EVENT_TYPE_CHECK
    )
    runtime_role = _quoted_runtime_role()
    op.execute(
        f"GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.server_deletions TO {runtime_role}"
    )


def downgrade() -> None:
    """Refuse to erase terminal deletion evidence or its published contract."""
    op.execute(
        """
        DO $$
        BEGIN
            IF EXISTS (SELECT 1 FROM server_deletions) THEN
                RAISE EXCEPTION 'cannot downgrade while server deletions are retained';
            END IF;
            IF EXISTS (SELECT 1 FROM servers WHERE deleted_at IS NOT NULL) THEN
                RAISE EXCEPTION 'cannot downgrade while a server is deleted';
            END IF;
            IF EXISTS (
                SELECT 1 FROM community_outbox
                WHERE event_type = 'servers.server_deleted.v1'
            ) THEN
                RAISE EXCEPTION 'cannot downgrade while server deletion events are retained';
            END IF;
        END
        $$;
        """
    )
    op.drop_constraint(op.f("ck_community_outbox_event_type"), "community_outbox", type_="check")
    op.create_check_constraint(
        op.f("ck_community_outbox_event_type"),
        "community_outbox",
        _PREVIOUS_EVENT_TYPE_CHECK,
    )
    runtime_role = _quoted_runtime_role()
    op.execute(f"REVOKE ALL PRIVILEGES ON TABLE public.server_deletions FROM {runtime_role}")
    op.drop_index("ix_server_deletions_unfinished", table_name="server_deletions")
    op.drop_table("server_deletions")
    op.drop_index("ix_servers_deleted", table_name="servers")
    op.drop_constraint(op.f("ck_servers_deletion_state"), "servers", type_="check")
    op.alter_column("servers", "default_role_id", nullable=False)
    op.alter_column("servers", "owner_membership_id", nullable=False)
    op.drop_column("servers", "deleted_by_user_id")
    op.drop_column("servers", "deleted_at")
