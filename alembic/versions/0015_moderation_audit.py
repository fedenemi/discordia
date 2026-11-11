"""Persist append-only moderation audit entries with reconstructable history.

Revision ID: 0015_moderation_audit
Revises: 0014_merge_channel_overrides
"""

import re

import sqlalchemy as sa

from alembic import context, op

revision = "0015_moderation_audit"
down_revision = "0014_merge_channel_overrides"
branch_labels = None
depends_on = None


def _runtime_role() -> str:
    """Quote only the validated configured runtime database identity."""
    role = context.config.attributes.get("runtime_role")
    if not isinstance(role, str) or re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", role) is None:
        raise ValueError("Invalid runtime role")
    return f'"{role}"'


def upgrade() -> None:
    """Create the log and backfill only identities retained by Servers.

    Operators must drain old writers before this migration. These locks make the
    backfill internally complete, but an old process restarted afterward would not
    stage the new audit row beside its mute or ban mutation.
    """
    op.execute("LOCK TABLE servers, memberships, member_mutes, server_bans IN SHARE MODE")
    op.create_table(
        "moderation_audit_entries",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("server_id", sa.Uuid(), nullable=False),
        sa.Column("action", sa.String(length=40), nullable=False),
        sa.Column("actor_user_id", sa.Uuid(), nullable=False),
        sa.Column("target_user_id", sa.Uuid(), nullable=False),
        sa.Column("occurred_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("channel_id", sa.Uuid(), nullable=True),
        sa.Column("message_id", sa.Uuid(), nullable=True),
        sa.Column("source_event_id", sa.Uuid(), nullable=True),
        sa.CheckConstraint(
            "action IN ('member_muted', 'member_mute_revoked', 'user_banned', "
            "'user_ban_revoked', 'message_deleted_by_moderator')",
            name=op.f("ck_moderation_audit_entries_action"),
        ),
        sa.CheckConstraint(
            "(action = 'message_deleted_by_moderator' AND channel_id IS NOT NULL "
            "AND message_id IS NOT NULL AND source_event_id IS NOT NULL) OR "
            "(action <> 'message_deleted_by_moderator' AND channel_id IS NULL "
            "AND message_id IS NULL AND source_event_id IS NULL)",
            name=op.f("ck_moderation_audit_entries_source_shape"),
        ),
        sa.ForeignKeyConstraint(
            ["server_id"],
            ["servers.id"],
            name=op.f("fk_moderation_audit_entries_server_id_servers"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_moderation_audit_entries")),
        sa.UniqueConstraint(
            "source_event_id",
            name="uq_moderation_audit_entries_source_event_id",
        ),
    )
    op.create_index(
        "ix_moderation_audit_entries_server_occurred_at_id",
        "moderation_audit_entries",
        ["server_id", "occurred_at", "id"],
    )
    op.execute("""
        INSERT INTO moderation_audit_entries (
            id, server_id, action, actor_user_id, target_user_id, occurred_at
        )
        SELECT md5('discordia:audit:mute:create:' || mute.id::text)::uuid,
               mute.server_id, 'member_muted', mute.created_by_user_id,
               membership.user_id, mute.created_at
        FROM member_mutes AS mute
        JOIN memberships AS membership
          ON membership.server_id = mute.server_id
         AND membership.id = mute.membership_id
    """)
    op.execute("""
        INSERT INTO moderation_audit_entries (
            id, server_id, action, actor_user_id, target_user_id, occurred_at
        )
        SELECT md5('discordia:audit:mute:revoke:' || mute.id::text)::uuid,
               mute.server_id, 'member_mute_revoked', mute.revoked_by_user_id,
               membership.user_id, mute.revoked_at
        FROM member_mutes AS mute
        JOIN memberships AS membership
          ON membership.server_id = mute.server_id
         AND membership.id = mute.membership_id
        WHERE mute.revoked_at IS NOT NULL
    """)
    op.execute("""
        INSERT INTO moderation_audit_entries (
            id, server_id, action, actor_user_id, target_user_id, occurred_at
        )
        SELECT md5('discordia:audit:ban:create:' || ban.id::text)::uuid,
               ban.server_id, 'user_banned', ban.created_by_user_id,
               ban.user_id, ban.created_at
        FROM server_bans AS ban
    """)
    op.execute("""
        INSERT INTO moderation_audit_entries (
            id, server_id, action, actor_user_id, target_user_id, occurred_at
        )
        SELECT md5('discordia:audit:ban:revoke:' || ban.id::text)::uuid,
               ban.server_id, 'user_ban_revoked', ban.revoked_by_user_id,
               ban.user_id, ban.revoked_at
        FROM server_bans AS ban
        WHERE ban.revoked_at IS NOT NULL
    """)
    op.execute(
        "GRANT SELECT, INSERT, DELETE ON TABLE public.moderation_audit_entries TO "
        + _runtime_role()
    )


def downgrade() -> None:
    """Refuse to erase any audit evidence; an unused empty schema may roll back."""
    op.execute("LOCK TABLE moderation_audit_entries IN ACCESS EXCLUSIVE MODE")
    if op.get_bind().scalar(sa.text("SELECT EXISTS (SELECT 1 FROM moderation_audit_entries)")):
        raise RuntimeError("Moderation audit history requires forward repair")
    op.drop_table("moderation_audit_entries")
