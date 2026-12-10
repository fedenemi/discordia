import pytest
from pydantic import ValidationError

from app.core.config import (
    AuthenticationSettings,
    DatabaseMigrationSettings,
    DatabaseSettings,
    RabbitMqSettings,
    RecoveryPublisherSettings,
    RecoverySettings,
    SessionRevocationPublisherSettings,
    Settings,
    TwoFactorSettings,
)


def test_settings_reads_nested_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DATABASE_HOST", "users-db")
    monkeypatch.setenv("DATABASE_PORT", "5432")
    monkeypatch.setenv("DATABASE_NAME", "discordia_users")
    monkeypatch.setenv("DATABASE_USER", "users_service")
    monkeypatch.setenv("DATABASE_PASSWORD", "not-a-real-secret")
    monkeypatch.setenv("AUTH_PRIVATE_KEY_PATH", "/run/secrets/users-auth-private")
    monkeypatch.setenv("AUTH_KEY_ID", "users-key-1")
    monkeypatch.setenv("GOOGLE_CLIENT_ID", "learner.apps.googleusercontent.com")
    monkeypatch.setenv("AUTH_PASSWORD_VERIFY_CONCURRENCY", "3")
    monkeypatch.setenv(
        "AUTH_REFRESH_COOKIE_ALLOWED_ORIGINS",
        '["https://web.example.test"]',
    )
    monkeypatch.setenv("HEALTH_READINESS_TIMEOUT_SECONDS", "1.5")
    monkeypatch.setenv("RABBITMQ_HOST", "rabbitmq")
    monkeypatch.setenv("RABBITMQ_USER", "users")
    monkeypatch.setenv("RABBITMQ_PASSWORD", "not-a-real-secret")
    monkeypatch.setenv("RECOVERY_PUBLISHER_ENABLED", "true")
    monkeypatch.setenv("TWO_FACTOR_ENABLED", "true")
    monkeypatch.setenv("TWO_FACTOR_ENCRYPTION_KEY_ID", "two-factor-key-v1")
    monkeypatch.setenv(
        "TWO_FACTOR_ENCRYPTION_KEY",
        "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
    )
    monkeypatch.setenv("INTERNAL_SERVICE_CREDENTIAL", "communications-only-secret")
    monkeypatch.setenv("CLOUDINARY_CLOUD_NAME", "test-cloud")
    monkeypatch.setenv("CLOUDINARY_API_KEY", "test-key")
    monkeypatch.setenv("CLOUDINARY_API_SECRET", "test-secret")

    settings = Settings(_env_file=None)

    assert settings.database.host == "users-db"
    assert settings.database.port == 5432
    assert settings.database.name == "discordia_users"
    assert settings.database.user == "users_service"
    assert settings.database.password.get_secret_value() == "not-a-real-secret"
    assert settings.auth.private_key_path.as_posix() == "/run/secrets/users-auth-private"
    assert settings.auth.key_id == "users-key-1"
    assert settings.google.client_id == "learner.apps.googleusercontent.com"
    assert settings.auth.access_token_ttl_seconds == 900
    assert settings.auth.session_ttl_seconds == 604800
    assert settings.auth.password_verify_concurrency == 3
    assert settings.auth.refresh_cookie_allowed_origin_values == frozenset(
        {"https://web.example.test"}
    )
    assert settings.health.readiness_timeout_seconds == 1.5
    assert settings.rabbitmq.host == "rabbitmq"
    assert settings.rabbitmq.user == "users"
    assert settings.recovery_publisher.enabled is True
    assert settings.two_factor.enabled is True
    assert settings.two_factor.encryption_material == ("two-factor-key-v1", bytes(range(32)))
    assert settings.internal_service.credential.get_secret_value() == "communications-only-secret"


def test_example_key_path_matches_the_documented_generator(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("AUTH_PRIVATE_KEY_PATH", raising=False)

    settings = Settings(_env_file=".env.example")

    assert settings.auth.private_key_path.as_posix() == (
        "../discordia-infra/.secrets/auth/users/private.pem"
    )


def test_production_requires_gateway_service_credential(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("DISCORDIA_ENVIRONMENT", "production")
    monkeypatch.delenv("GATEWAY_SERVICE_CREDENTIAL", raising=False)
    monkeypatch.setenv("DATABASE_HOST", "database")
    monkeypatch.setenv("DATABASE_PORT", "5432")
    monkeypatch.setenv("DATABASE_NAME", "discordia_users")
    monkeypatch.setenv("DATABASE_USER", "runtime")
    monkeypatch.setenv("DATABASE_PASSWORD", "not-a-real-secret")

    with pytest.raises(ValidationError, match="GATEWAY_SERVICE_CREDENTIAL"):
        Settings(_env_file=None)


def test_production_requires_internal_service_credential(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("DISCORDIA_ENVIRONMENT", "production")
    monkeypatch.setenv("GATEWAY_SERVICE_CREDENTIAL", "gateway-only-secret")
    monkeypatch.delenv("INTERNAL_SERVICE_CREDENTIAL", raising=False)
    monkeypatch.setenv("DATABASE_HOST", "database")
    monkeypatch.setenv("DATABASE_PORT", "5432")
    monkeypatch.setenv("DATABASE_NAME", "discordia_users")
    monkeypatch.setenv("DATABASE_USER", "runtime")
    monkeypatch.setenv("DATABASE_PASSWORD", "not-a-real-secret")

    with pytest.raises(ValidationError, match="INTERNAL_SERVICE_CREDENTIAL"):
        Settings(_env_file=None)


@pytest.mark.parametrize("concurrency", [0, 9])
def test_password_verification_concurrency_is_bounded(concurrency: int) -> None:
    with pytest.raises(ValidationError):
        AuthenticationSettings(password_verify_concurrency=concurrency)


def test_recovery_is_disabled_without_key_material() -> None:
    recovery = RecoverySettings()

    assert recovery.enabled is False


def test_two_factor_is_disabled_without_dedicated_key_material() -> None:
    assert TwoFactorSettings().enabled is False


def test_recovery_publisher_is_independently_disabled_by_default() -> None:
    assert RecoveryPublisherSettings().enabled is False


def test_session_revocation_publisher_is_disabled_by_default() -> None:
    assert SessionRevocationPublisherSettings().enabled is False


def test_enabled_rabbitmq_parameters_release_secret_only_at_adapter_boundary() -> None:
    rabbitmq = RabbitMqSettings(
        host="rabbitmq",
        user="users",
        password="not-a-real-secret",
    )

    assert rabbitmq.connection_parameters == {
        "host": "rabbitmq",
        "port": 5672,
        "login": "users",
        "password": "not-a-real-secret",
        "virtualhost": "/",
        "timeout": 2.0,
    }
    assert rabbitmq.events_exchange == "discordia.events"
    assert "not-a-real-secret" not in repr(rabbitmq)


@pytest.mark.parametrize(
    "rabbitmq",
    [
        RabbitMqSettings(host="", user="users", password="secret"),
        RabbitMqSettings(host="rabbitmq", password="secret"),
        RabbitMqSettings(host="rabbitmq", user="users"),
        RabbitMqSettings(
            host="rabbitmq",
            user="users",
            password="secret",
            virtual_host="",
        ),
    ],
)
def test_enabled_rabbitmq_requires_complete_connection_parameters(
    rabbitmq: RabbitMqSettings,
) -> None:
    with pytest.raises(ValueError):
        _ = rabbitmq.connection_parameters


def test_enabled_recovery_decodes_canonical_aes_256_key() -> None:
    recovery = RecoverySettings(
        enabled=True,
        envelope_key_id="recovery-key-v1",
        envelope_key="AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
    )

    assert recovery.envelope_material == ("recovery-key-v1", bytes(range(32)))


def test_enabled_two_factor_decodes_canonical_dedicated_key() -> None:
    two_factor = TwoFactorSettings(
        enabled=True,
        encryption_key_id="two-factor-key-v1",
        encryption_key="AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
    )

    assert two_factor.encryption_material == ("two-factor-key-v1", bytes(range(32)))


@pytest.mark.parametrize(
    ("key_id", "key"),
    [
        ("", "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"),
        ("unsafe key", "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"),
        ("two-factor-key-v1", "short"),
        ("two-factor-key-v1", "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8="),
    ],
)
def test_enabled_two_factor_rejects_invalid_encryption_configuration(
    key_id: str,
    key: str,
) -> None:
    two_factor = TwoFactorSettings(
        enabled=True,
        encryption_key_id=key_id,
        encryption_key=key,
    )

    with pytest.raises(ValueError) as caught:
        _ = two_factor.encryption_material

    assert key not in str(caught.value)
    assert key not in repr(two_factor)


@pytest.mark.parametrize(
    ("key_id", "key"),
    [
        ("", "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"),
        ("unsafe key", "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"),
        ("recovery-key-v1", "short"),
        ("recovery-key-v1", "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8="),
    ],
)
def test_enabled_recovery_rejects_invalid_envelope_configuration(key_id: str, key: str) -> None:
    recovery = RecoverySettings(enabled=True, envelope_key_id=key_id, envelope_key=key)

    with pytest.raises(ValueError):
        _ = recovery.envelope_material


def test_invalid_recovery_key_is_absent_from_startup_error_surfaces() -> None:
    submitted_key = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8="
    recovery = RecoverySettings(
        enabled=True,
        envelope_key_id="recovery-key-v1",
        envelope_key=submitted_key,
    )

    with pytest.raises(ValueError) as caught:
        _ = recovery.envelope_material

    assert submitted_key not in str(caught.value)
    assert submitted_key not in repr(caught.value)
    assert submitted_key not in repr(recovery)
    assert submitted_key not in repr(recovery.model_dump())


@pytest.mark.parametrize(
    "origin",
    ["https://web.example.test/path", "https://user@web.example.test", "ftp://example.test"],
)
def test_trusted_browser_origins_reject_non_origin_urls(origin: str) -> None:
    with pytest.raises(ValidationError):
        AuthenticationSettings(refresh_cookie_allowed_origins=(origin,))


def test_database_url_encodes_special_password_characters() -> None:
    database = DatabaseSettings(
        host="localhost",
        port=5432,
        name="discordia_users",
        user="users_service",
        password="characters:@/remain-valid",
    )

    assert database.url.drivername == "postgresql+asyncpg"
    assert database.url.password == "characters:@/remain-valid"
    assert database.url.database == "discordia_users"


def test_database_password_is_required() -> None:
    with pytest.raises(ValidationError):
        DatabaseSettings(
            host="localhost",
            port=5432,
            name="discordia_users",
            user="users_service",
        )


def test_migration_settings_do_not_require_runtime_credentials(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("DATABASE_HOST", "database")
    monkeypatch.setenv("DATABASE_PORT", "5432")
    monkeypatch.setenv("DATABASE_NAME", "service_database")
    monkeypatch.setenv("DATABASE_MIGRATION_USER", "migration_user")
    monkeypatch.setenv("DATABASE_MIGRATION_PASSWORD", "migration-password")
    monkeypatch.setenv("DATABASE_RUNTIME_ROLE", "runtime_user")
    monkeypatch.delenv("DATABASE_USER", raising=False)
    monkeypatch.delenv("DATABASE_PASSWORD", raising=False)

    migration = DatabaseMigrationSettings(_env_file=None)

    assert migration.database_host == "database"
    assert migration.database_name == "service_database"
    assert migration.database_migration_user == "migration_user"
    assert migration.database_migration_password.get_secret_value() == "migration-password"
    assert migration.database_runtime_role == "runtime_user"


@pytest.mark.parametrize(
    "runtime_role",
    ["MixedCase", "role-with-dash", "9starts_with_digit", "a" * 64, "role;SELECT 1"],
)
def test_migration_runtime_role_must_be_a_simple_postgresql_identifier(
    monkeypatch: pytest.MonkeyPatch,
    runtime_role: str,
) -> None:
    monkeypatch.setenv("DATABASE_HOST", "database")
    monkeypatch.setenv("DATABASE_PORT", "5432")
    monkeypatch.setenv("DATABASE_NAME", "service_database")
    monkeypatch.setenv("DATABASE_MIGRATION_USER", "migration_user")
    monkeypatch.setenv("DATABASE_MIGRATION_PASSWORD", "migration-password")
    monkeypatch.setenv("DATABASE_RUNTIME_ROLE", runtime_role)

    with pytest.raises(ValidationError):
        DatabaseMigrationSettings(_env_file=None)
