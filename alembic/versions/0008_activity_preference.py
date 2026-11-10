"""Persist the independently versioned activity preference and its outbox event.

Revision ID: 0008_activity_preference
Revises: 0007_custom_status
"""

import sqlalchemy as sa

from alembic import op

revision = "0008_activity_preference"
down_revision = "0007_custom_status"
branch_labels = None
depends_on = None

OLD_TYPES = (
    "'users.account_security_changed.v1', 'users.session_revoked.v1', "
    "'users.password_recovery_requested.v1'"
)
NEW_TYPE = "'users.activity_preference_changed.v1'"


def upgrade() -> None:
    op.add_column(
        "profiles",
        sa.Column("activity_preference", sa.String(16), nullable=False, server_default="automatic"),
    )
    op.add_column(
        "profiles",
        sa.Column(
            "activity_preference_version", sa.BigInteger(), nullable=False, server_default="1"
        ),
    )
    op.create_check_constraint(
        op.f("ck_profiles_activity_preference"),
        "profiles",
        "activity_preference IN ('automatic', 'do_not_disturb', 'invisible')",
    )
    op.create_check_constraint(
        op.f("ck_profiles_activity_preference_version"),
        "profiles",
        "activity_preference_version > 0",
    )
    op.drop_constraint(op.f("ck_identity_outbox_event_type"), "identity_outbox", type_="check")
    op.create_check_constraint(
        op.f("ck_identity_outbox_event_type"),
        "identity_outbox",
        f"event_type IN ({OLD_TYPES}, {NEW_TYPE})",
    )


def downgrade() -> None:
    """Reject rollback once any preference history would be silently discarded."""
    connection = op.get_bind()
    if connection.execute(
        sa.text(
            "SELECT EXISTS (SELECT 1 FROM profiles WHERE activity_preference != 'automatic' "
            "OR activity_preference_version != 1) OR EXISTS (SELECT 1 FROM identity_outbox "
            "WHERE event_type = 'users.activity_preference_changed.v1')"
        )
    ).scalar():
        raise RuntimeError("Cannot downgrade retained activity preferences or events")
    op.drop_constraint(op.f("ck_identity_outbox_event_type"), "identity_outbox", type_="check")
    op.create_check_constraint(
        op.f("ck_identity_outbox_event_type"), "identity_outbox", f"event_type IN ({OLD_TYPES})"
    )
    op.drop_constraint(op.f("ck_profiles_activity_preference_version"), "profiles", type_="check")
    op.drop_constraint(op.f("ck_profiles_activity_preference"), "profiles", type_="check")
    op.drop_column("profiles", "activity_preference_version")
    op.drop_column("profiles", "activity_preference")
