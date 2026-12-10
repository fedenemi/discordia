"""Add server-owned custom emojis and the manage_emojis role permission.

Revision ID: 0019_custom_emojis
Revises: 0018_merge_moderation_audit
"""

import re
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import context, op

revision: str = "0019_custom_emojis"
down_revision: str | Sequence[str] | None = "0018_merge_moderation_audit"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_PREVIOUS_PERMISSION_CHECK = (
    "permission IN ('view_channels', 'send_messages', 'connect_voice', 'speak', "
    "'create_invites', 'manage_channels', 'manage_roles', 'ban_members', 'manage_messages', "
    "'administrator', 'add_reactions', 'mention_everyone')"
)
_PERMISSION_CHECK = (
    "permission IN ('view_channels', 'send_messages', 'connect_voice', 'speak', "
    "'create_invites', 'manage_channels', 'manage_roles', 'ban_members', 'manage_messages', "
    "'administrator', 'add_reactions', 'mention_everyone', 'manage_emojis')"
)


def upgrade() -> None:
    """Widen the permission vocabulary and create the bounded emoji catalog.

    No existing role receives ``manage_emojis``; owners and administrators keep
    their application-level bypass. The runtime role may insert and delete
    emojis but never update them, because an emoji's name and image are
    immutable identities referenced by message tokens and stored reactions.
    """
    op.drop_constraint(op.f("ck_role_permissions_permission"), "role_permissions", type_="check")
    op.create_check_constraint(
        op.f("ck_role_permissions_permission"), "role_permissions", _PERMISSION_CHECK
    )
    op.create_table(
        "custom_emojis",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("server_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(length=32), nullable=False),
        sa.Column("image_url", sa.Text(), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint("name ~ '^[A-Za-z0-9_]{2,32}$'", name=op.f("ck_custom_emojis_name")),
        sa.ForeignKeyConstraint(["server_id"], ["servers.id"], ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("server_id", "name", name=op.f("uq_custom_emojis_server_id_name")),
    )

    role = context.config.attributes["runtime_role"]
    if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", role):
        raise ValueError("Invalid runtime role")
    op.execute(f'GRANT SELECT, INSERT, DELETE ON custom_emojis TO "{role}"')


def downgrade() -> None:
    """Refuse to discard uploaded emojis or manage_emojis grants.

    The table lock prevents a concurrent upload between the emptiness check and
    the drop. Recreating the old permission check validates existing rows, so a
    remaining ``manage_emojis`` grant also aborts the transaction.
    """
    connection = op.get_bind()
    connection.execute(sa.text("LOCK TABLE custom_emojis IN ACCESS EXCLUSIVE MODE"))
    if connection.execute(sa.text("SELECT EXISTS (SELECT 1 FROM custom_emojis)")).scalar_one():
        raise RuntimeError("Cannot downgrade after custom emojis have been uploaded")
    op.drop_table("custom_emojis")
    op.drop_constraint(op.f("ck_role_permissions_permission"), "role_permissions", type_="check")
    op.create_check_constraint(
        op.f("ck_role_permissions_permission"), "role_permissions", _PREVIOUS_PERMISSION_CHECK
    )
