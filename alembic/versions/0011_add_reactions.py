"""Allow explicit reaction grants without assigning them to roles.

Revision ID: 0011_add_reactions
Revises: 0010_server_settings
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0011_add_reactions"
down_revision: str | Sequence[str] | None = "0010_server_settings"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_PREVIOUS_PERMISSION_CHECK = (
    "permission IN ('view_channels', 'send_messages', 'connect_voice', 'speak', "
    "'create_invites', 'manage_channels', 'manage_roles', 'ban_members', 'manage_messages', "
    "'administrator')"
)
_PERMISSION_CHECK = (
    "permission IN ('view_channels', 'send_messages', 'connect_voice', 'speak', "
    "'create_invites', 'manage_channels', 'manage_roles', 'ban_members', 'manage_messages', "
    "'administrator', 'add_reactions')"
)


def upgrade() -> None:
    """Widen the stored permission vocabulary without granting new authority."""
    op.drop_constraint(op.f("ck_role_permissions_permission"), "role_permissions", type_="check")
    op.create_check_constraint(
        op.f("ck_role_permissions_permission"), "role_permissions", _PERMISSION_CHECK
    )


def downgrade() -> None:
    """Restore the previous vocabulary only if no reaction grants remain.

    PostgreSQL validates existing rows when recreating the old check. If any
    role still has ``add_reactions``, that validation fails and Alembic's
    transaction rolls back both the constraint change and revision update.
    Operators must explicitly remove those grants before retrying; rollback
    never silently discards permission state.
    """
    op.drop_constraint(op.f("ck_role_permissions_permission"), "role_permissions", type_="check")
    op.create_check_constraint(
        op.f("ck_role_permissions_permission"), "role_permissions", _PREVIOUS_PERMISSION_CHECK
    )
