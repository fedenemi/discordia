"""Notify the community outbox publisher when a row is committed.

Revision ID: 0022_outbox_notify
Revises: 0021_live_dispatch
Create Date: 2026-11-16
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0022_outbox_notify"
down_revision: str | Sequence[str] | None = "0021_live_dispatch"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Install a statement-level trigger that signals the listening publisher.

    PostgreSQL delivers ``pg_notify`` only when the inserting transaction commits
    and never for one that rolls back, so the signal cannot run ahead of the row
    it announces. The payload is empty: the notification is a wake-up hint and
    the table remains the only record of work. One notification per statement is
    enough because a woken publisher drains every due row. The trigger changes
    no data and needs no privilege beyond inserting into the table.
    """
    op.execute(
        """
        CREATE FUNCTION community_outbox_notify() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
            PERFORM pg_notify('community_outbox', '');
            RETURN NULL;
        END
        $$
        """
    )
    op.execute(
        """
        CREATE TRIGGER community_outbox_notify
        AFTER INSERT ON community_outbox
        FOR EACH STATEMENT EXECUTE FUNCTION community_outbox_notify()
        """
    )


def downgrade() -> None:
    """Remove only the signal; rows stay and the safety sweep still drains them."""
    op.execute("DROP TRIGGER community_outbox_notify ON community_outbox")
    op.execute("DROP FUNCTION community_outbox_notify()")
