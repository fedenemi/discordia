"""Persist scoped channel exceptions and their independent edit revision.

Revision ID: 0012_channel_role_overrides
Revises: 0011_add_reactions
"""

import re

import sqlalchemy as sa

from alembic import context, op

revision = "0012_channel_role_overrides"
down_revision = "0011_add_reactions"
branch_labels = None
depends_on = None


def _runtime_role() -> str:
    """Quote the validated configured runtime identity, never a request value."""
    role = context.config.attributes.get("runtime_role")
    if not isinstance(role, str) or re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", role) is None:
        raise ValueError("Invalid runtime role")
    return f'"{role}"'


def upgrade() -> None:
    """Backfill inheritance without modifying existing role grants or access."""
    op.add_column(
        "channels",
        sa.Column(
            "permissions_version", sa.BigInteger(), nullable=False, server_default=sa.text("1")
        ),
    )
    op.create_check_constraint(
        op.f("ck_channels_permissions_version"), "channels", "permissions_version > 0"
    )
    op.create_unique_constraint("uq_channels_server_id_id", "channels", ["server_id", "id"])
    op.create_table(
        "channel_role_overrides",
        sa.Column("server_id", sa.Uuid(), nullable=False),
        sa.Column("channel_id", sa.Uuid(), nullable=False),
        sa.Column("role_id", sa.Uuid(), nullable=False),
        sa.Column("permission", sa.String(32), nullable=False),
        sa.Column("effect", sa.String(5), nullable=False),
        sa.ForeignKeyConstraint(
            ["server_id"],
            ["servers.id"],
            name="fk_channel_role_overrides_server_id_servers",
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint(
            "server_id", "channel_id", "role_id", "permission", name="pk_channel_role_overrides"
        ),
        sa.ForeignKeyConstraint(
            ["server_id", "channel_id"],
            ["channels.server_id", "channels.id"],
            name="fk_channel_role_overrides_channel",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["server_id", "role_id"],
            ["roles.server_id", "roles.id"],
            name="fk_channel_role_overrides_role",
            ondelete="CASCADE",
        ),
        sa.CheckConstraint(
            "permission IN ('view_channels', 'send_messages', 'manage_messages', "
            "'add_reactions', 'connect_voice', 'speak')",
            name=op.f("ck_channel_role_overrides_permission"),
        ),
        sa.CheckConstraint(
            "effect IN ('allow', 'deny')", name=op.f("ck_channel_role_overrides_effect")
        ),
    )
    op.create_index(
        "ix_channel_role_overrides_server_role_channel",
        "channel_role_overrides",
        ["server_id", "role_id", "channel_id"],
    )
    op.execute(
        "GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.channel_role_overrides TO "
        + _runtime_role()
    )


def downgrade() -> None:
    """Refuse loss of restrictions or edit history, even after all rules were cleared.

    Locking both tables closes a concurrent-write gap between the safety check
    and removal. Advanced revisions may be held by old client forms; silently
    resetting them would permit stale edits after an upgrade. Operators should
    stop writers and repair forward after the feature has been used.
    """
    op.execute("LOCK TABLE channels, channel_role_overrides IN ACCESS EXCLUSIVE MODE")
    op.execute("""DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM channel_role_overrides)
           OR EXISTS (SELECT 1 FROM channels WHERE permissions_version <> 1)
        THEN RAISE EXCEPTION 'Channel permission state prevents downgrade'; END IF;
        END $$""")
    op.drop_table("channel_role_overrides")
    op.drop_constraint("uq_channels_server_id_id", "channels", type_="unique")
    op.drop_constraint(op.f("ck_channels_permissions_version"), "channels", type_="check")
    op.drop_column("channels", "permissions_version")
