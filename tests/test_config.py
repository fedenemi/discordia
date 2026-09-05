import pytest
from pydantic import ValidationError

from app.core.config import MongoMigrationCredentials, MongoSettings, Settings


def test_settings_reads_nested_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("MONGODB_HOST", "communications-db")
    monkeypatch.setenv("MONGODB_PORT", "27017")
    monkeypatch.setenv("MONGODB_NAME", "discordia_communications")
    monkeypatch.setenv("MONGODB_USER", "communications_service")
    monkeypatch.setenv("MONGODB_PASSWORD", "not-a-real-secret")
    monkeypatch.setenv("MONGODB_AUTH_SOURCE", "admin")
    monkeypatch.setenv("HEALTH_READINESS_TIMEOUT_SECONDS", "1.5")

    settings = Settings(_env_file=None)

    assert settings.mongodb.host == "communications-db"
    assert settings.mongodb.port == 27017
    assert settings.mongodb.name == "discordia_communications"
    assert settings.mongodb.password.get_secret_value() == "not-a-real-secret"
    assert settings.health.readiness_timeout_seconds == 1.5


def test_mongodb_uri_encodes_credentials() -> None:
    mongodb = MongoSettings(
        host="localhost",
        port=27017,
        name="discordia_communications",
        user="communications@service",
        password="characters:@/remain-valid",
    )

    assert "communications%40service" in mongodb.uri
    assert "characters%3A%40%2Fremain-valid" in mongodb.uri
    assert mongodb.uri.endswith("/discordia_communications?authSource=discordia_communications")


def test_mongodb_auth_source_can_be_overridden() -> None:
    mongodb = MongoSettings(
        host="localhost",
        port=27017,
        name="discordia_communications",
        user="communications_service",
        password="not-a-real-secret",
        auth_source="admin",
    )

    assert mongodb.uri.endswith("/discordia_communications?authSource=admin")


def test_mongodb_password_is_required() -> None:
    with pytest.raises(ValidationError):
        MongoSettings(
            host="localhost",
            port=27017,
            name="discordia_communications",
            user="communications_service",
        )


def test_migration_credentials_replace_only_runtime_identity(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("MONGODB_MIGRATION_USER", "migration_user")
    monkeypatch.setenv("MONGODB_MIGRATION_PASSWORD", "migration-password")
    runtime = MongoSettings(
        host="database",
        port=27017,
        name="discordia_communications",
        user="runtime_user",
        password="runtime-password",
        auth_source="discordia_communications",
    )

    migration = MongoMigrationCredentials(_env_file=None).apply_to(runtime)

    assert migration.host == runtime.host
    assert migration.name == runtime.name
    assert migration.user == "migration_user"
    assert migration.password.get_secret_value() == "migration-password"
