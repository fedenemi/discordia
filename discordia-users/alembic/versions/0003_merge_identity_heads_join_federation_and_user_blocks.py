"""join federation and user blocks

Revision ID: 0003_merge_identity_heads
Revises: 0002_federated_identity, 0002_user_blocks
Create Date: 2026-10-20 13:44:24.752981
"""

from collections.abc import Sequence

revision: str = "0003_merge_identity_heads"
down_revision: str | Sequence[str] | None = ("0002_federated_identity", "0002_user_blocks")
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    pass


def downgrade() -> None:
    """Downgrade schema."""
    pass
