"""Notify outbox publishers when an identity outbox row is committed.

Revision ID: 0010_outbox_notify
Revises: 0009_platform_incidents
"""

from alembic import op

revision = "0010_outbox_notify"
down_revision = "0009_platform_incidents"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Install a statement-level trigger that signals the listening publishers.

    PostgreSQL delivers ``pg_notify`` only when the inserting transaction commits
    and never for one that rolls back, so the signal cannot run ahead of the row
    it announces. The payload is empty: the notification is a wake-up hint and
    the table remains the only record of work. One notification per statement is
    enough because a woken publisher drains every due row. The trigger changes
    no data and needs no privilege beyond inserting into the table.
    """
    op.execute(
        """
        CREATE FUNCTION identity_outbox_notify() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
            PERFORM pg_notify('identity_outbox', '');
            RETURN NULL;
        END
        $$
        """
    )
    op.execute(
        """
        CREATE TRIGGER identity_outbox_notify
        AFTER INSERT ON identity_outbox
        FOR EACH STATEMENT EXECUTE FUNCTION identity_outbox_notify()
        """
    )


def downgrade() -> None:
    """Remove only the signal; rows stay and the publishers' sweep still drains them."""
    op.execute("DROP TRIGGER identity_outbox_notify ON identity_outbox")
    op.execute("DROP FUNCTION identity_outbox_notify()")
