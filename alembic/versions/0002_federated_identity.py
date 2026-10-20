"""Add Google identities and single-use login challenges; allow passwordless users.

Revision ID: 0002_federated_identity
Revises: 0001_identity_schema
"""

import re

import sqlalchemy as sa

from alembic import context, op

revision = "0002_federated_identity"
down_revision = "0001_identity_schema"
branch_labels = None
depends_on = None


def upgrade() -> None:
    role = context.config.attributes.get("runtime_role")
    if not isinstance(role, str) or re.fullmatch(r"[a-z_][a-z0-9_]{0,62}", role) is None:
        raise RuntimeError("a valid DATABASE_RUNTIME_ROLE is required")
    op.alter_column("users", "password_hash", existing_type=sa.Text(), nullable=True)
    op.create_table(
        "federated_identities",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="RESTRICT"), nullable=False
        ),
        sa.Column("provider", sa.String(16), nullable=False),
        sa.Column("subject", sa.String(255), nullable=False),
        sa.UniqueConstraint("provider", "subject", name="uq_federated_identity_subject"),
        sa.UniqueConstraint("user_id", "provider", name="uq_federated_identity_user"),
        sa.CheckConstraint("provider = 'google'", name=op.f("ck_federated_identities_provider")),
        sa.CheckConstraint(
            "length(subject) > 0", name=op.f("ck_federated_identities_subject_nonempty")
        ),
    )
    op.create_table(
        "federated_login_attempts",
        sa.Column("nonce", sa.String(64), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "length(nonce) = 64", name=op.f("ck_federated_login_attempts_nonce_length")
        ),
        sa.CheckConstraint(
            "expires_at > created_at AND expires_at <= created_at + interval '5 minutes'",
            name=op.f("ck_federated_login_attempts_expiry"),
        ),
    )
    op.create_index(
        "ix_federated_login_attempts_expiry", "federated_login_attempts", ["expires_at"]
    )
    op.execute(sa.text(f'GRANT SELECT, INSERT ON public.federated_identities TO "{role}"'))
    op.execute(
        sa.text(f'GRANT SELECT, INSERT, DELETE ON public.federated_login_attempts TO "{role}"')
    )


def downgrade() -> None:
    # Refuse data loss or invented credentials. Disable federation as the normal
    # operational rollback; restore real passwords before a structural downgrade.
    if op.get_bind().scalar(
        sa.text("SELECT EXISTS (SELECT 1 FROM users WHERE password_hash IS NULL)")
    ):
        raise RuntimeError("Cannot downgrade while passwordless accounts exist; retain the schema")
    op.drop_table("federated_login_attempts")
    op.drop_table("federated_identities")
    op.alter_column("users", "password_hash", existing_type=sa.Text(), nullable=False)
