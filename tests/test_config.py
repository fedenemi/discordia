import pytest
from pydantic import ValidationError

from app.core.config import DatabaseMigrationCredentials, DatabaseSettings, Settings


def test_settings_reads_nested_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DATABASE_HOST", "users-db")
    monkeypatch.setenv("DATABASE_PORT", "5432")
    monkeypatch.setenv("DATABASE_NAME", "discordia_users")
    monkeypatch.setenv("DATABASE_USER", "users_service")
    monkeypatch.setenv("DATABASE_PASSWORD", "not-a-real-secret")
    monkeypatch.setenv("HEALTH_READINESS_TIMEOUT_SECONDS", "1.5")

    settings = Settings(_env_file=None)

    assert settings.database.host == "users-db"
    assert settings.database.port == 5432
    assert settings.database.name == "discordia_users"
    assert settings.database.user == "users_service"
    assert settings.database.password.get_secret_value() == "not-a-real-secret"
    assert settings.health.readiness_timeout_seconds == 1.5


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


def test_migration_credentials_replace_only_runtime_identity(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("DATABASE_MIGRATION_USER", "migration_user")
    monkeypatch.setenv("DATABASE_MIGRATION_PASSWORD", "migration-password")
    runtime = DatabaseSettings(
        host="database",
        port=5432,
        name="service_database",
        user="runtime_user",
        password="runtime-password",
    )

    migration = DatabaseMigrationCredentials(_env_file=None).apply_to(runtime)

    assert migration.host == runtime.host
    assert migration.name == runtime.name
    assert migration.user == "migration_user"
    assert migration.password.get_secret_value() == "migration-password"
