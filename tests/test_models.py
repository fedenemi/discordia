from sqlalchemy import ForeignKeyConstraint

from app.db.base import Base
from app.modules.community.models import Channel, Server

EXPECTED_TABLES = {
    "servers",
    "memberships",
    "invitations",
    "categories",
    "channels",
    "roles",
    "role_permissions",
    "membership_roles",
    "server_bans",
    "ownership_transfers",
    "channel_deletions",
    "community_outbox",
}


def test_community_models_register_exactly_the_approved_tables() -> None:
    assert set(Base.metadata.tables) == EXPECTED_TABLES
    assert Server.__table__.c.id.default is not None
    assert Server.__table__.c.id.default.is_callable


def test_owner_and_default_role_constraints_are_deferred_and_use_alter() -> None:
    constraints = {
        constraint.name: constraint
        for constraint in Server.__table__.constraints
        if isinstance(constraint, ForeignKeyConstraint)
    }

    for name in ("fk_servers_owner_membership", "fk_servers_default_role"):
        assert constraints[name].deferrable is True
        assert constraints[name].initially == "DEFERRED"
        assert constraints[name].use_alter is True


def test_channel_names_use_null_aware_scoped_uniqueness() -> None:
    constraint = next(
        constraint
        for constraint in Channel.__table__.constraints
        if constraint.name == "uq_channels_server_id_category_id_name"
    )

    assert constraint.dialect_options["postgresql"]["nulls_not_distinct"] is True


def test_text_channel_visibility_index_matches_keyset_query() -> None:
    index = next(
        index
        for index in Channel.__table__.indexes
        if index.name == "ix_channels_server_text_created_at_id"
    )

    assert [column.name for column in index.columns] == ["server_id", "created_at", "id"]
    assert index.unique is False
    assert str(index.dialect_options["postgresql"]["where"]) == "kind = 'text'"


def test_all_server_id_columns_have_direct_ownership_foreign_keys() -> None:
    tables_with_server_id = [
        table for table in Base.metadata.tables.values() if "server_id" in table.c
    ]

    assert len(tables_with_server_id) == 10
    for table in tables_with_server_id:
        assert any(
            foreign_key.parent.name == "server_id" and foreign_key.target_fullname == "servers.id"
            for foreign_key in table.foreign_keys
        )
