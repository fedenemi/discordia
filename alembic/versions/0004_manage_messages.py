"""Allow explicit message-moderation grants without assigning them to roles.

Revision ID: 0004_manage_messages
Revises: 0003_owner_membership_backfill
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0004_manage_messages"
down_revision: str | Sequence[str] | None = "0003_owner_membership_backfill"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_PREVIOUS_PERMISSION_CHECK = (
    "permission IN ('view_channels', 'send_messages', 'connect_voice', 'speak', "
    "'create_invites', 'manage_channels', 'manage_roles', 'ban_members', 'administrator')"
)
_PERMISSION_CHECK = (
    "permission IN ('view_channels', 'send_messages', 'connect_voice', 'speak', "
    "'create_invites', 'manage_channels', 'manage_roles', 'ban_members', 'manage_messages', "
    "'administrator')"
)


def upgrade() -> None:
    """Widen the stored permission vocabulary without granting new authority."""
    op.drop_constraint(op.f("ck_role_permissions_permission"), "role_permissions", type_="check")
    op.create_check_constraint(
        op.f("ck_role_permissions_permission"), "role_permissions", _PERMISSION_CHECK
    )


def downgrade() -> None:
    """Restore the previous vocabulary only if no moderation grants remain.

    PostgreSQL validates existing rows when recreating the old check. If any
    role still has ``manage_messages``, that validation fails and Alembic's
    transaction rolls back both the constraint change and revision update.
    Operators must explicitly remove those grants before retrying; rollback
    never silently discards permission state.
    """
    op.drop_constraint(op.f("ck_role_permissions_permission"), "role_permissions", type_="check")
    op.create_check_constraint(
        op.f("ck_role_permissions_permission"), "role_permissions", _PREVIOUS_PERMISSION_CHECK
    )
