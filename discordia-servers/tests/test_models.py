from sqlalchemy import CheckConstraint, ForeignKeyConstraint, UniqueConstraint

from app.db.base import Base
from app.modules.community.models import (
    Category,
    Channel,
    MemberMute,
    ModerationAuditEntry,
    ModerationReport,
    Server,
    ServerDeletion,
)

EXPECTED_TABLES = {
    "servers",
    "memberships",
    "member_mutes",
    "invitations",
    "categories",
    "channels",
    "roles",
    "role_permissions",
    "membership_roles",
    "server_bans",
    "moderation_audit_entries",
    "ownership_transfers",
    "channel_deletions",
    "server_deletions",
    "community_outbox",
    "server_first_joins",
    "server_metrics_state",
    "server_membership_days",
    "channel_role_overrides",
    "custom_emojis",
    "forbidden_words",
    "moderation_reports",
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


def test_navigation_positions_are_nonnegative_and_deferred_unique() -> None:
    category_constraint = next(
        constraint
        for constraint in Category.__table__.constraints
        if constraint.name == "uq_categories_server_id_position"
    )
    channel_constraint = next(
        constraint
        for constraint in Channel.__table__.constraints
        if constraint.name == "uq_channels_server_id_category_id_position"
    )

    assert category_constraint.deferrable is True
    assert category_constraint.initially == "DEFERRED"
    assert channel_constraint.deferrable is True
    assert channel_constraint.initially == "DEFERRED"
    assert channel_constraint.dialect_options["postgresql"]["nulls_not_distinct"] is True
    assert any(
        isinstance(constraint, CheckConstraint) and constraint.name == "ck_categories_position"
        for constraint in Category.__table__.constraints
    )
    assert any(
        isinstance(constraint, CheckConstraint) and constraint.name == "ck_channels_position"
        for constraint in Channel.__table__.constraints
    )


def test_text_channel_visibility_index_matches_keyset_query() -> None:
    index = next(
        index
        for index in Channel.__table__.indexes
        if index.name == "ix_channels_server_text_created_at_id"
    )

    assert [column.name for column in index.columns] == ["server_id", "created_at", "id"]
    assert index.unique is False
    assert str(index.dialect_options["postgresql"]["where"]) == "kind = 'text'"


def test_member_mute_constraints_scope_identity_and_membership_incarnation() -> None:
    constraints = {constraint.name: constraint for constraint in MemberMute.__table__.constraints}
    request_identity = constraints["uq_member_mutes_server_actor_request"]
    membership = constraints["fk_member_mutes_membership"]

    assert isinstance(request_identity, UniqueConstraint)
    assert [column.name for column in request_identity.columns] == [
        "server_id",
        "created_by_user_id",
        "request_id",
    ]
    assert isinstance(membership, ForeignKeyConstraint)
    assert [element.target_fullname for element in membership.elements] == [
        "memberships.server_id",
        "memberships.id",
    ]
    assert {element.ondelete for element in membership.elements} == {"CASCADE"}


def test_member_mute_access_index_matches_current_decision_query() -> None:
    index = next(
        index
        for index in MemberMute.__table__.indexes
        if index.name == "ix_member_mutes_server_membership_expires_at"
    )

    assert [column.name for column in index.columns] == [
        "server_id",
        "membership_id",
        "expires_at",
    ]
    assert index.unique is False
    assert str(index.dialect_options["postgresql"]["where"]) == "revoked_at IS NULL"


def test_moderation_audit_preserves_source_identity_and_keyset_order() -> None:
    constraints = {
        constraint.name: constraint for constraint in ModerationAuditEntry.__table__.constraints
    }
    assert isinstance(constraints["uq_moderation_audit_entries_source_event_id"], UniqueConstraint)
    index = next(
        index
        for index in ModerationAuditEntry.__table__.indexes
        if index.name == "ix_moderation_audit_entries_server_occurred_at_id"
    )
    assert [column.name for column in index.columns] == ["server_id", "occurred_at", "id"]


def test_server_deletion_has_one_terminal_event_and_unfinished_index() -> None:
    constraints = {
        constraint.name: constraint for constraint in ServerDeletion.__table__.constraints
    }
    assert isinstance(constraints["uq_server_deletions_event_id"], UniqueConstraint)
    index = next(
        index
        for index in ServerDeletion.__table__.indexes
        if index.name == "ix_server_deletions_unfinished"
    )
    assert [column.name for column in index.columns] == ["requested_at", "server_id"]
    assert str(index.dialect_options["postgresql"]["where"]) == "completed_at IS NULL"


def test_moderation_report_indexes_protect_retry_and_pending_target_identity() -> None:
    constraints = {
        constraint.name: constraint for constraint in ModerationReport.__table__.constraints
    }
    request = constraints["uq_moderation_reports_server_reporter_request"]
    assert isinstance(request, UniqueConstraint)
    assert [column.name for column in request.columns] == [
        "server_id",
        "reporter_user_id",
        "request_id",
    ]
    reason = constraints["ck_moderation_reports_reason_normalized"]
    assert isinstance(reason, CheckConstraint)
    indexes = {index.name: index for index in ModerationReport.__table__.indexes}
    user_pending = indexes["uq_moderation_reports_pending_user"]
    assert str(user_pending.dialect_options["postgresql"]["where"]) == (
        "status = 'pending' AND target_type = 'user'"
    )
    assert (
        str(indexes["uq_moderation_reports_pending_message"].dialect_options["postgresql"]["where"])
        == "status = 'pending' AND target_type = 'message'"
    )


def test_all_server_id_columns_have_direct_ownership_foreign_keys() -> None:
    tables_with_server_id = [
        table for table in Base.metadata.tables.values() if "server_id" in table.c
    ]

    assert len(tables_with_server_id) == 19
    for table in tables_with_server_id:
        assert any(
            foreign_key.parent.name == "server_id" and foreign_key.target_fullname == "servers.id"
            for foreign_key in table.foreign_keys
        )
