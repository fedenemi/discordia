"""Add membership-scoped temporary mute persistence.

Revision ID: 0004_member_mutes
Revises: 0003_owner_membership_backfill
Create Date: 2026-10-04
"""

import re
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import context, op

revision: str = "0004_member_mutes"
down_revision: str | Sequence[str] | None = "0003_owner_membership_backfill"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ROLE_PATTERN = re.compile(r"^[a-z_][a-z0-9_]{0,62}$")
_INDEX_NAME = "ix_member_mutes_server_membership_expires_at"


def _quoted_runtime_role() -> str:
    """Return the validated runtime role supplied by the migration process."""
    runtime_role = context.config.attributes.get("runtime_role")
    if not isinstance(runtime_role, str) or _ROLE_PATTERN.fullmatch(runtime_role) is None:
        raise RuntimeError("a valid DATABASE_RUNTIME_ROLE is required")
    return f'"{runtime_role}"'


def upgrade() -> None:
    """Create temporary mute state and grant only runtime data access."""
    op.create_table(
        "member_mutes",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("server_id", sa.Uuid(), nullable=False),
        sa.Column("membership_id", sa.Uuid(), nullable=False),
        sa.Column("created_by_user_id", sa.Uuid(), nullable=False),
        sa.Column("request_id", sa.Uuid(), nullable=False),
        sa.Column("reason", sa.String(length=500), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_by_user_id", sa.Uuid(), nullable=True),
        sa.CheckConstraint(
            "expires_at > created_at",
            name=op.f("ck_member_mutes_expiry"),
        ),
        sa.CheckConstraint(
            "(revoked_at IS NULL) = (revoked_by_user_id IS NULL)",
            name=op.f("ck_member_mutes_revocation_pair"),
        ),
        sa.CheckConstraint(
            "revoked_at IS NULL OR revoked_at >= created_at",
            name=op.f("ck_member_mutes_revocation"),
        ),
        sa.ForeignKeyConstraint(
            ["server_id"],
            ["servers.id"],
            name=op.f("fk_member_mutes_server_id_servers"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["server_id", "membership_id"],
            ["memberships.server_id", "memberships.id"],
            name=op.f("fk_member_mutes_membership"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_member_mutes")),
        sa.UniqueConstraint(
            "server_id",
            "created_by_user_id",
            "request_id",
            name=op.f("uq_member_mutes_server_actor_request"),
        ),
    )
    op.create_index(
        _INDEX_NAME,
        "member_mutes",
        ["server_id", "membership_id", "expires_at"],
        postgresql_where=sa.text("revoked_at IS NULL"),
    )
    runtime_role = _quoted_runtime_role()
    op.execute(
        f"GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.member_mutes TO {runtime_role}"
    )


def downgrade() -> None:
    """Revoke runtime access and remove temporary mute history."""
    runtime_role = _quoted_runtime_role()
    op.execute(f"REVOKE ALL PRIVILEGES ON TABLE public.member_mutes FROM {runtime_role}")
    op.drop_index(_INDEX_NAME, table_name="member_mutes")
    op.drop_table("member_mutes")
