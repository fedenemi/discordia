"""Join metrics and channel-rule histories without rewriting applied migrations.

Revision ID: 0014_merge_channel_overrides
Revises: 0013_member_growth, 0012_channel_role_overrides
"""

revision = "0014_merge_channel_overrides"
down_revision = ("0013_member_growth", "0012_channel_role_overrides")
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Keep both completed schemas and expose one deployable head."""


def downgrade() -> None:
    """Leave each parent's independent forward-repair guards in force."""
