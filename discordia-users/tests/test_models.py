from sqlalchemy import CheckConstraint, ForeignKeyConstraint

from app.db.base import Base
from app.modules.identity.models import User

EXPECTED_TABLES = {
    "platform_incidents",
    "user_activity_days",
    "user_activity_coverage",
    "users",
    "profiles",
    "sessions",
    "device_pin_credentials",
    "password_reset_tokens",
    "account_actions",
    "identity_outbox",
    "user_blocks",
    "federated_identities",
    "federated_login_attempts",
    "two_factor_configurations",
    "two_factor_recovery_codes",
    "two_factor_challenges",
}


def test_identity_models_register_exactly_the_approved_tables() -> None:
    assert set(Base.metadata.tables) == EXPECTED_TABLES
    assert User.__table__.c.id.default is not None
    assert User.__table__.c.id.default.is_callable


def test_every_internal_user_reference_restricts_physical_deletion() -> None:
    foreign_keys = [
        constraint
        for table in Base.metadata.tables.values()
        for constraint in table.constraints
        if isinstance(constraint, ForeignKeyConstraint)
    ]

    assert len(foreign_keys) == 15
    assert {constraint.ondelete for constraint in foreign_keys} == {"RESTRICT"}
    assert {
        element.target_fullname for constraint in foreign_keys for element in constraint.elements
    } == {"users.id"}


def test_approved_conditional_and_prefix_indexes_are_mapped() -> None:
    indexes = {
        index.name: index for table in Base.metadata.tables.values() for index in table.indexes
    }

    assert indexes["uq_password_reset_tokens_outstanding_user"].unique is True
    assert "consumed_at IS NULL" in str(
        indexes["uq_password_reset_tokens_outstanding_user"].dialect_options["postgresql"]["where"]
    )
    assert indexes["ix_users_email_prefix"].dialect_options["postgresql"]["ops"] == {
        "email": "text_pattern_ops"
    }
    assert indexes["ix_profiles_display_name_prefix"].dialect_options["postgresql"]["ops"] == {
        "display_name_lower": "text_pattern_ops"
    }
    assert [
        str(expression)
        for expression in indexes["ix_user_blocks_blocker_created_at_blocked"].expressions
    ] == ["user_blocks.blocker_user_id", "created_at DESC", "blocked_user_id DESC"]


def test_user_block_mapping_enforces_directed_distinct_pairs() -> None:
    table = Base.metadata.tables["user_blocks"]
    checks = {
        constraint.name: str(constraint.sqltext)
        for constraint in table.constraints
        if isinstance(constraint, CheckConstraint)
    }

    assert tuple(column.name for column in table.primary_key.columns) == (
        "blocker_user_id",
        "blocked_user_id",
    )
    assert checks["ck_user_blocks_distinct_users"] == "blocker_user_id <> blocked_user_id"


def test_session_mapping_contains_the_seven_day_limit() -> None:
    checks = {
        constraint.name: str(constraint.sqltext)
        for constraint in Base.metadata.tables["sessions"].constraints
        if isinstance(constraint, CheckConstraint)
    }

    assert "interval '7 days'" in checks["ck_sessions_expiry"]


def test_device_pin_mapping_bounds_failure_and_lock_state() -> None:
    checks = {
        constraint.name: str(constraint.sqltext)
        for constraint in Base.metadata.tables["device_pin_credentials"].constraints
        if isinstance(constraint, CheckConstraint)
    }

    assert "failed_attempts <= 5" in checks["ck_device_pin_credentials_failed_attempts"]
    assert "failed_attempts = 5" in checks["ck_device_pin_credentials_lock_requires_limit"]


def test_two_factor_mapping_enforces_lifecycle_hashes_and_attempt_limit() -> None:
    checks = {
        constraint.name: str(constraint.sqltext)
        for table_name in (
            "two_factor_configurations",
            "two_factor_recovery_codes",
            "two_factor_challenges",
        )
        for constraint in Base.metadata.tables[table_name].constraints
        if isinstance(constraint, CheckConstraint)
    }

    assert "status = 'pending'" in checks["ck_two_factor_configurations_lifecycle"]
    assert "octet_length(code_hash) = 32" in checks["ck_two_factor_recovery_codes_hash_length"]
    assert "failed_attempts <= 5" in checks["ck_two_factor_challenges_failed_attempts"]
    assert (
        "authenticated_security_version > 0"
        in (checks["ck_two_factor_challenges_security_version"])
    )
