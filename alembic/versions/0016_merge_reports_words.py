"""Merge the moderation-report and forbidden-word migration histories.

Revision ID: 0016_merge_reports_words
Revises: 0015_moderation_reports, 0015_forbidden_words
"""

revision = "0016_merge_reports_words"
down_revision = ("0015_moderation_reports", "0015_forbidden_words")
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Reconcile both additive histories without changing either owned schema."""


def downgrade() -> None:
    """Return to both preserved heads without deleting either capability."""
