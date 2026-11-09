"""Allow explicit mention_everyone role grants without automatic assignment.

Revision ID: 0017_mention_everyone
Revises: 0016_merge_reports_words
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0017_mention_everyone"
down_revision: str | Sequence[str] | None = "0016_merge_reports_words"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_PREVIOUS_PERMISSION_CHECK = (
    "permission IN ('view_channels', 'send_messages', 'connect_voice', 'speak', "
    "'create_invites', 'manage_channels', 'manage_roles', 'ban_members', 'manage_messages', "
    "'administrator', 'add_reactions')"
)
_PERMISSION_CHECK = (
    "permission IN ('view_channels', 'send_messages', 'connect_voice', 'speak', "
    "'create_invites', 'manage_channels', 'manage_roles', 'ban_members', 'manage_messages', "
    "'administrator', 'add_reactions', 'mention_everyone')"
)


def upgrade() -> None:
    """Widen the stored permission vocabulary without granting new authority."""
    op.drop_constraint(op.f("ck_role_permissions_permission"), "role_permissions", type_="check")
    op.create_check_constraint(
        op.f("ck_role_permissions_permission"), "role_permissions", _PERMISSION_CHECK
    )


def downgrade() -> None:
    """Restore the previous vocabulary only if no mention_everyone grants remain.

    PostgreSQL validates existing rows when recreating the old check constraint.
    If any role still has ``mention_everyone``, that validation fails and Alembic's
    transaction rolls back both the constraint recreation and revision update.
    Operators must explicitly remove those grants before retrying; rollback
    never silently discards permission state.
    """
    op.drop_constraint(op.f("ck_role_permissions_permission"), "role_permissions", type_="check")
    op.create_check_constraint(
        op.f("ck_role_permissions_permission"), "role_permissions", _PREVIOUS_PERMISSION_CHECK
    )
