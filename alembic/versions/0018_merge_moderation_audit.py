"""Merge the moderation-audit history into the integrated mention head.

Revision ID: 0018_merge_moderation_audit
Revises: 0017_mention_everyone, 0015_moderation_audit
"""

revision = "0018_merge_moderation_audit"
down_revision = ("0017_mention_everyone", "0015_moderation_audit")
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Reconcile both additive histories without changing either owned schema."""


def downgrade() -> None:
    """Return to both preserved heads without deleting either capability."""
