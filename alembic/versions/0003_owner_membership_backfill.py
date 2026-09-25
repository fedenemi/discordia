"""Backfill owner membership events for Notifications unread projections.

Revision ID: 0003_owner_membership_backfill
Revises: 0002_visibility_channel_index
Create Date: 2026-09-25
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0003_owner_membership_backfill"
down_revision: str | Sequence[str] | None = "0002_visibility_channel_index"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_EVENT_ID_SQL = """
(
    substr(md5('discordia-owner-membership-backfill-v1:' || memberships.id::text), 1, 8)
    || '-' || substr(md5('discordia-owner-membership-backfill-v1:' || memberships.id::text), 9, 4)
    || '-' || substr(md5('discordia-owner-membership-backfill-v1:' || memberships.id::text), 13, 4)
    || '-' || substr(md5('discordia-owner-membership-backfill-v1:' || memberships.id::text), 17, 4)
    || '-' || substr(md5('discordia-owner-membership-backfill-v1:' || memberships.id::text), 21, 12)
)::uuid
""".strip()


def upgrade() -> None:
    """Queue one deterministic current-membership event for every existing owner."""
    op.execute(
        f"""
        INSERT INTO community_outbox (
            id,
            server_id,
            event_type,
            access_version,
            payload,
            created_at,
            available_at,
            attempt_count
        )
        SELECT
            {_EVENT_ID_SQL},
            servers.id,
            'servers.membership_changed.v1',
            servers.access_version,
            jsonb_build_object(
                'server_id', servers.id::text,
                'user_id', memberships.user_id::text,
                'membership_id', memberships.id::text,
                'present', true,
                'access_version', servers.access_version,
                'actor_id', memberships.user_id::text,
                'changed_at', memberships.joined_at
            ),
            memberships.joined_at,
            now(),
            0
        FROM servers
        JOIN memberships ON memberships.id = servers.owner_membership_id
        ON CONFLICT (id) DO NOTHING
        """
    )


def downgrade() -> None:
    """Remove only deterministic outbox rows created by this migration."""
    op.execute(
        f"""
        DELETE FROM community_outbox AS outbox
        USING memberships
        WHERE outbox.id = {_EVENT_ID_SQL}
        """
    )
