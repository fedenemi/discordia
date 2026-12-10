"""Add per-account password-login failure and lock state to users.

Revision ID: 0012_password_login_lockout
Revises: 0011_live_dispatch
"""

import sqlalchemy as sa

from alembic import op

revision = "0012_password_login_lockout"
down_revision = "0011_live_dispatch"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Start every existing account unlocked; the defaults also serve older writers.

    The runtime role already holds table-level UPDATE on ``users``, which covers the
    new columns, so no grant changes. A constant default does not rewrite the table.
    """
    op.add_column(
        "users",
        sa.Column(
            "password_failed_attempts", sa.Integer(), nullable=False, server_default=sa.text("0")
        ),
    )
    op.add_column(
        "users",
        sa.Column("password_locked_until", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_check_constraint(
        op.f("ck_users_password_failed_attempts"),
        "users",
        "password_failed_attempts >= 0 AND password_failed_attempts <= 5",
    )
    op.create_check_constraint(
        op.f("ck_users_password_lock_requires_limit"),
        "users",
        "password_locked_until IS NULL OR password_failed_attempts = 5",
    )


def downgrade() -> None:
    """Drop the lockout state after rolling back readers; active locks are lost."""
    op.drop_constraint(op.f("ck_users_password_lock_requires_limit"), "users", type_="check")
    op.drop_constraint(op.f("ck_users_password_failed_attempts"), "users", type_="check")
    op.drop_column("users", "password_locked_until")
    op.drop_column("users", "password_failed_attempts")
