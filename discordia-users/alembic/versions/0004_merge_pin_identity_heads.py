"""Join the integrated identity head with device PIN credentials.

Revision ID: 0004_merge_pin_identity_heads
Revises: 0003_merge_identity_heads, 0002_device_pin_credentials
Create Date: 2026-10-20
"""

from collections.abc import Sequence

revision: str = "0004_merge_pin_identity_heads"
down_revision: str | Sequence[str] | None = (
    "0003_merge_identity_heads",
    "0002_device_pin_credentials",
)
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Join both applied histories without changing database state."""
    pass


def downgrade() -> None:
    """Split the revision graph without reverting either parent schema."""
    pass
