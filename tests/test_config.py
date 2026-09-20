import pytest
from pydantic import ValidationError

from app.core.config import (
    AuthenticationSettings,
    DatabaseMigrationSettings,
    DatabaseSettings,
    Settings,
)


def test_settings_reads_nested_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DATABASE_HOST", "users-db")
    monkeypatch.setenv("DATABASE_PORT", "5432")
    monkeypatch.setenv("DATABASE_NAME", "discordia_users")
    monkeypatch.setenv("DATABASE_USER", "users_service")
    monkeypatch.setenv("DATABASE_PASSWORD", "not-a-real-secret")
    monkeypatch.setenv("AUTH_PRIVATE_KEY_PATH", "/run/secrets/users-auth-private")
    monkeypatch.setenv("AUTH_KEY_ID", "users-key-1")
    monkeypatch.setenv("AUTH_PASSWORD_VERIFY_CONCURRENCY", "3")
    monkeypatch.setenv(
        "AUTH_REFRESH_COOKIE_ALLOWED_ORIGINS",
        '["https://web.example.test"]',
    )
    monkeypatch.setenv("HEALTH_READINESS_TIMEOUT_SECONDS", "1.5")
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
    assert settings.auth.access_token_ttl_seconds == 900
    assert settings.auth.session_ttl_seconds == 604800
    assert settings.auth.password_verify_concurrency == 3
    assert settings.auth.refresh_cookie_allowed_origin_values == frozenset(
        {"https://web.example.test"}
    )
    assert settings.health.readiness_timeout_seconds == 1.5


def test_example_key_path_matches_the_documented_generator(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("AUTH_PRIVATE_KEY_PATH", raising=False)

    settings = Settings(_env_file=".env.example")

    assert settings.auth.private_key_path.as_posix() == (
        "../discordia-infra/.secrets/auth/users/private.pem"
    )


@pytest.mark.parametrize("concurrency", [0, 9])
def test_password_verification_concurrency_is_bounded(concurrency: int) -> None:
    with pytest.raises(ValidationError):
        AuthenticationSettings(password_verify_concurrency=concurrency)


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
