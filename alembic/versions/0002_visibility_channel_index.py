"""Add the text-channel keyset index used by the visibility provider.

Revision ID: 0002_visibility_channel_index
Revises: 0001_community_schema
Create Date: 2026-09-18
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0002_visibility_channel_index"
down_revision: str | Sequence[str] | None = "0001_community_schema"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_INDEX_NAME = "ix_channels_server_text_created_at_id"


def upgrade() -> None:
    """Create the ordered partial index for visible text-channel pages."""
    op.create_index(
        _INDEX_NAME,
        "channels",
        ["server_id", "created_at", "id"],
        postgresql_where=sa.text("kind = 'text'"),
    )


def downgrade() -> None:
    """Remove the visibility-provider keyset index."""
    op.drop_index(_INDEX_NAME, table_name="channels")
