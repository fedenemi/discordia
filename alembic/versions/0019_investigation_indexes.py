"""Index reports and audit entries by the user they concern for staff dossiers.

Revision ID: 0019_investigation_indexes
Revises: 0018_merge_moderation_audit

Staff user dossiers read reports received and moderation actions across every
server. The existing indexes lead with ``server_id`` and cannot serve a lookup by
user without a full table scan. These additive indexes change no data, so a
downgrade only removes them.
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0019_investigation_indexes"
down_revision: str | Sequence[str] | None = "0018_merge_moderation_audit"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create newest-first keyset indexes keyed by the reported or moderated user."""
    op.create_index(
        "ix_moderation_reports_target_created_at_id",
        "moderation_reports",
        ["target_user_id", "created_at", "id"],
    )
    op.create_index(
        "ix_moderation_audit_entries_target_occurred_at_id",
        "moderation_audit_entries",
        ["target_user_id", "occurred_at", "id"],
    )


def downgrade() -> None:
    """Drop only the investigation indexes; reports and audit rows are untouched."""
    op.drop_index(
        "ix_moderation_audit_entries_target_occurred_at_id",
        table_name="moderation_audit_entries",
    )
    op.drop_index("ix_moderation_reports_target_created_at_id", table_name="moderation_reports")
