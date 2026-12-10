"""Store independent server settings and admit their future invalidation event.

Revision ID: 0010_server_settings
Revises: 0009_channel_ordering
Create Date: 2026-10-19
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0010_server_settings"
down_revision: str | Sequence[str] | None = "0009_channel_ordering"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_PREVIOUS_EVENT_TYPE_CHECK = (
    "event_type IN ('servers.membership_changed.v1', "
    "'servers.permissions_changed.v1', 'servers.channel_deleted.v1', "
    "'servers.access_changed.v1', 'servers.server_deleted.v1')"
)
_EVENT_TYPE_CHECK = (
    "event_type IN ('servers.membership_changed.v1', "
    "'servers.permissions_changed.v1', 'servers.channel_deleted.v1', "
    "'servers.access_changed.v1', 'servers.server_deleted.v1', "
    "'servers.settings_changed.v1')"
)


def upgrade() -> None:
    """Give old roots the same settings defaults as newly created communities.

    This includes terminal audit roots without restoring any owned resources.
    Names, icons, audit data and independent access/order revisions are retained.
    The wider outbox vocabulary permits future writers but starts no publisher.
    """
    op.add_column(
        "servers", sa.Column("banner_url", sa.Text(), nullable=True, server_default=sa.text("NULL"))
    )
    op.add_column(
        "servers",
        sa.Column("settings_version", sa.BigInteger(), nullable=False, server_default=sa.text("1")),
    )
    op.create_check_constraint(
        op.f("ck_servers_settings_version"), "servers", "settings_version > 0"
    )
    op.drop_constraint(op.f("ck_community_outbox_event_type"), "community_outbox", type_="check")
    op.create_check_constraint(
        op.f("ck_community_outbox_event_type"), "community_outbox", _EVENT_TYPE_CHECK
    )


def downgrade() -> None:
    """Refuse to erase saved banner references, edit history or delivery intent.

    Operators must stop settings writers and retire open edit forms first. The
    table locks also prevent a write racing the guard before columns are dropped.
    Every check precedes DDL, and Alembic's transaction keeps refusal lossless.
    Provider bytes are never touched; forward repair is preferred after editing.
    """
    op.execute("LOCK TABLE servers, community_outbox IN ACCESS EXCLUSIVE MODE")
    op.execute(
        """
        DO $$
        BEGIN
            IF EXISTS (SELECT 1 FROM servers WHERE banner_url IS NOT NULL) THEN
                RAISE EXCEPTION 'cannot downgrade while server banners are retained';
            END IF;
            IF EXISTS (SELECT 1 FROM servers WHERE settings_version > 1) THEN
                RAISE EXCEPTION 'cannot downgrade while server settings revisions are retained';
            END IF;
            IF EXISTS (
                SELECT 1 FROM community_outbox
                WHERE event_type = 'servers.settings_changed.v1'
            ) THEN
                RAISE EXCEPTION 'cannot downgrade while server settings events are retained';
            END IF;
        END
        $$;
        """
    )
    op.drop_constraint(op.f("ck_community_outbox_event_type"), "community_outbox", type_="check")
    op.create_check_constraint(
        op.f("ck_community_outbox_event_type"), "community_outbox", _PREVIOUS_EVENT_TYPE_CHECK
    )
    op.drop_constraint(op.f("ck_servers_settings_version"), "servers", type_="check")
    op.drop_column("servers", "settings_version")
    op.drop_column("servers", "banner_url")
