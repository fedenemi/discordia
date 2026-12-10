"""Allow live dispatch events in the identity outbox.

Revision ID: 0011_live_dispatch
Revises: 0010_outbox_notify
"""

import sqlalchemy as sa

from alembic import op

revision = "0011_live_dispatch"
down_revision = "0010_outbox_notify"
branch_labels = None
depends_on = None

OLD_TYPES = (
    "'users.account_security_changed.v1', 'users.session_revoked.v1', "
    "'users.password_recovery_requested.v1', 'users.activity_preference_changed.v1'"
)
NEW_TYPE = "'users.live_dispatch.v1'"
CONSTRAINT = "ck_identity_outbox_event_type"


def upgrade() -> None:
    """Widen only the accepted event types; no row or column changes.

    Live rows reuse the existing outbox, its commit notification and its
    publisher transport, so a profile, block or incident change and the cue that
    announces it commit or roll back together.
    """
    op.drop_constraint(op.f(CONSTRAINT), "identity_outbox", type_="check")
    op.create_check_constraint(
        op.f(CONSTRAINT), "identity_outbox", f"event_type IN ({OLD_TYPES}, {NEW_TYPE})"
    )


def downgrade() -> None:
    """Discard undelivered live cues, then restore the previous constraint.

    A live row is only a hint to connected clients, which reconcile from Users
    on reconnection; deleting pending ones loses no state.
    """
    op.execute(sa.text("DELETE FROM identity_outbox WHERE event_type = 'users.live_dispatch.v1'"))
    op.drop_constraint(op.f(CONSTRAINT), "identity_outbox", type_="check")
    op.create_check_constraint(op.f(CONSTRAINT), "identity_outbox", f"event_type IN ({OLD_TYPES})")
