"""Add server-owned forbidden words and an independent edit revision."""

import re

import sqlalchemy as sa

from alembic import context, op

revision = "0015_forbidden_words"
down_revision = "0014_merge_channel_overrides"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "servers",
        sa.Column("forbidden_words_version", sa.BigInteger(), nullable=False, server_default="1"),
    )
    op.create_check_constraint(
        op.f("ck_servers_forbidden_words_version"), "servers", "forbidden_words_version > 0"
    )
    op.create_table(
        "forbidden_words",
        sa.Column("server_id", sa.Uuid(), nullable=False),
        sa.Column("word", sa.String(length=64), nullable=False),
        sa.ForeignKeyConstraint(["server_id"], ["servers.id"], ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("server_id", "word"),
    )

    role = context.config.attributes["runtime_role"]
    if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", role):
        raise ValueError("Invalid runtime role")
    op.execute(f'GRANT SELECT, INSERT, DELETE ON forbidden_words TO "{role}"')


def downgrade() -> None:
    """Refuse to discard configured words or edit history, including cleared lists."""
    connection = op.get_bind()
    connection.execute(sa.text("LOCK TABLE servers, forbidden_words IN ACCESS EXCLUSIVE MODE"))
    if connection.execute(
        sa.text(
            "SELECT EXISTS (SELECT 1 FROM forbidden_words) OR "
            "EXISTS (SELECT 1 FROM servers WHERE forbidden_words_version > 1)"
        )
    ).scalar_one():
        raise RuntimeError("Cannot downgrade after forbidden words have been edited")
    op.drop_table("forbidden_words")
    op.drop_constraint(op.f("ck_servers_forbidden_words_version"), "servers", type_="check")
    op.drop_column("servers", "forbidden_words_version")
