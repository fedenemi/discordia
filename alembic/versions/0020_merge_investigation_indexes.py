"""Merge the investigation indexes into the integrated custom emoji head.

Revision ID: 0020_merge_investigation_indexes
Revises: 0019_custom_emojis, 0019_investigation_indexes
"""

revision = "0020_merge_investigation_indexes"
down_revision = ("0019_custom_emojis", "0019_investigation_indexes")
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Reconcile both additive histories without changing either owned schema."""


def downgrade() -> None:
    """Return to both preserved heads without deleting either capability."""
