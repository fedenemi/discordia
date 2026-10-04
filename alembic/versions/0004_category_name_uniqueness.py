"""Require one exact category name per server without rewriting existing data.

Revision ID: 0004_category_name_uniqueness
Revises: 0003_owner_membership_backfill
Create Date: 2026-10-04
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0004_category_name_uniqueness"
down_revision: str | Sequence[str] | None = "0003_owner_membership_backfill"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_CATEGORY_NAME_CONSTRAINT = "uq_categories_server_id_name"
_DUPLICATE_CATEGORY_NAMES = sa.text(
    """
    SELECT server_id, name, COUNT(*)
    FROM categories
    GROUP BY server_id, name
    HAVING COUNT(*) > 1
    """
)


def upgrade() -> None:
    """Reject pre-existing duplicate names before creating the uniqueness constraint.

    Historical duplicates require an explicit product decision. This migration
    deliberately neither renames nor deletes categories because either action
    would silently alter navigation presented to members.
    """
    duplicate = op.get_bind().execute(_DUPLICATE_CATEGORY_NAMES).first()
    if duplicate is not None:
        raise RuntimeError("Cannot add category name uniqueness while duplicates exist")
    op.create_unique_constraint(
        _CATEGORY_NAME_CONSTRAINT,
        "categories",
        ["server_id", "name"],
    )


def downgrade() -> None:
    """Remove only the category-name uniqueness constraint."""
    op.drop_constraint(_CATEGORY_NAME_CONSTRAINT, "categories", type_="unique")
