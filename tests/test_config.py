import pytest
from pydantic import ValidationError

from app.core.config import MongoMigrationSettings, MongoSettings, Settings


def test_settings_reads_nested_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    values = {
        "MONGODB_HOST": "communications-db",
        "MONGODB_PORT": "27017",
        "MONGODB_NAME": "discordia_communications",
        "MONGODB_USER": "communications_service",
        "MONGODB_PASSWORD": "not-a-real-secret",
        "MONGODB_AUTH_SOURCE": "admin",
        "MONGODB_REPLICA_SET": "communications-rs",
        "MONGODB_DIRECT_CONNECTION": "true",
        "MONGODB_TLS": "true",
        "MONGODB_SERVER_SELECTION_TIMEOUT_SECONDS": "4",
        "MONGODB_CONNECT_TIMEOUT_SECONDS": "3",
        "MONGODB_SOCKET_TIMEOUT_SECONDS": "2",
        "MONGODB_MAX_POOL_SIZE": "17",
        "MONGODB_WAIT_QUEUE_TIMEOUT_SECONDS": "1",
        "HEALTH_READINESS_TIMEOUT_SECONDS": "1.5",
    }
    for name, value in values.items():
        monkeypatch.setenv(name, value)

    settings = Settings(_env_file=None)

    assert settings.mongodb.host == "communications-db"
    assert settings.mongodb.replica_set == "communications-rs"
    assert settings.mongodb.direct_connection is True
    assert settings.mongodb.tls is True
    assert settings.mongodb.server_selection_timeout_seconds == 4
    assert settings.mongodb.connect_timeout_seconds == 3
    assert settings.mongodb.socket_timeout_seconds == 2
    assert settings.mongodb.max_pool_size == 17
    assert settings.mongodb.wait_queue_timeout_seconds == 1
    assert settings.mongodb.password.get_secret_value() == "not-a-real-secret"
    assert settings.health.readiness_timeout_seconds == 1.5


def test_mongodb_topology_defaults_are_production_safe() -> None:
    mongodb = MongoSettings(
        host="localhost",
        port=27017,
        name="discordia_communications",
        user="communications_service",
        password="not-a-real-secret",
    )

    assert mongodb.auth_source is None
    assert mongodb.replica_set is None
    assert mongodb.direct_connection is False
    assert mongodb.tls is False
    assert "not-a-real-secret" not in repr(mongodb)


def test_mongodb_password_is_required() -> None:
    with pytest.raises(ValidationError):
        MongoSettings(
            host="localhost",
            port=27017,
            name="discordia_communications",
            user="communications_service",
        )


def test_migration_settings_do_not_require_runtime_credentials(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    values = {
        "MONGODB_HOST": "database",
        "MONGODB_PORT": "27017",
        "MONGODB_NAME": "discordia_communications",
        "MONGODB_AUTH_SOURCE": "admin",
        "MONGODB_REPLICA_SET": "communications-rs",
        "MONGODB_DIRECT_CONNECTION": "true",
        "MONGODB_TLS": "false",
        "MONGODB_SERVER_SELECTION_TIMEOUT_SECONDS": "4",
        "MONGODB_CONNECT_TIMEOUT_SECONDS": "3",
        "MONGODB_SOCKET_TIMEOUT_SECONDS": "2",
        "MONGODB_MAX_POOL_SIZE": "11",
        "MONGODB_WAIT_QUEUE_TIMEOUT_SECONDS": "1",
        "MONGODB_MIGRATION_USER": "migration_user",
        "MONGODB_MIGRATION_PASSWORD": "migration-password",
    }
    for name, value in values.items():
        monkeypatch.setenv(name, value)
    monkeypatch.delenv("MONGODB_USER", raising=False)
    monkeypatch.delenv("MONGODB_PASSWORD", raising=False)

    migration = MongoMigrationSettings(_env_file=None).to_mongo_settings()

    assert migration.host == "database"
    assert migration.replica_set == "communications-rs"
    assert migration.direct_connection is True
    assert migration.user == "migration_user"
    assert migration.password.get_secret_value() == "migration-password"
    assert migration.max_pool_size == 11
