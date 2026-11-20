"""Add the per-server live sequence and admit client-facing live events.

Revision ID: 0021_live_dispatch
Revises: 0020_merge_investigation_indexes
Create Date: 2026-11-16
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0021_live_dispatch"
down_revision: str | Sequence[str] | None = "0020_merge_investigation_indexes"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_PREVIOUS_EVENT_TYPE_CHECK = (
    "event_type IN ('servers.membership_changed.v1', "
    "'servers.permissions_changed.v1', 'servers.channel_deleted.v1', "
    "'servers.access_changed.v1', 'servers.server_deleted.v1', "
    "'servers.settings_changed.v1')"
)
_EVENT_TYPE_CHECK = (
    "event_type IN ('servers.membership_changed.v1', "
    "'servers.permissions_changed.v1', 'servers.channel_deleted.v1', "
    "'servers.access_changed.v1', 'servers.server_deleted.v1', "
    "'servers.settings_changed.v1', 'servers.live_dispatch.v1')"
)


def upgrade() -> None:
    """Give every existing server a starting live sequence and widen the outbox.

    The constant default is applied without rewriting the table. Existing
    revisions, events and audit roots are untouched. Widening the vocabulary lets
    mutation transactions record ``servers.live_dispatch.v1`` rows; it publishes
    nothing by itself.
    """
    op.add_column(
        "servers",
        sa.Column("live_seq", sa.BigInteger(), nullable=False, server_default=sa.text("1")),
    )
    op.create_check_constraint(op.f("ck_servers_live_seq"), "servers", "live_seq > 0")
    op.drop_constraint(op.f("ck_community_outbox_event_type"), "community_outbox", type_="check")
    op.create_check_constraint(
        op.f("ck_community_outbox_event_type"), "community_outbox", _EVENT_TYPE_CHECK
    )


def downgrade() -> None:
    """Drop live ordering after discarding only undelivered presentation events.

    Live events repeat state that the authoritative tables already hold, and a
    client that misses one repairs itself by reconnecting and re-reading. Deleting
    their outbox rows therefore loses no business fact, unlike the membership,
    permission and deletion events that share the table and are left in place.
    The lock stops a writer adding a live row between the delete and the narrower
    check.
    """
    op.execute("LOCK TABLE servers, community_outbox IN ACCESS EXCLUSIVE MODE")
    op.execute("DELETE FROM community_outbox WHERE event_type = 'servers.live_dispatch.v1'")
    op.drop_constraint(op.f("ck_community_outbox_event_type"), "community_outbox", type_="check")
    op.create_check_constraint(
        op.f("ck_community_outbox_event_type"), "community_outbox", _PREVIOUS_EVENT_TYPE_CHECK
    )
    op.drop_constraint(op.f("ck_servers_live_seq"), "servers", type_="check")
    op.drop_column("servers", "live_seq")
