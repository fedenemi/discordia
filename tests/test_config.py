import pytest
from pydantic import ValidationError

from app.core.config import (
    InternalServiceIngressSettings,
    MongoMigrationSettings,
    MongoSettings,
    OutboxSettings,
    RabbitMQSettings,
    ServersSettings,
    Settings,
)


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
        "INTERNAL_SERVICE_AUTH_HEADER": "X-Service-Authorization",
        "INTERNAL_SERVICE_CREDENTIAL": "internal-service-token",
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
    assert settings.internal_service.auth_header == "X-Service-Authorization"
    assert settings.internal_service.credential.get_secret_value() == "internal-service-token"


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


def test_rabbitmq_settings_validation() -> None:
    settings = RabbitMQSettings(
        host="rabbitmq.local",
        user="test_user",
        password="test_password",
    )
    assert settings.host == "rabbitmq.local"
    assert settings.port == 5672
    assert settings.virtual_host == "/"
    assert settings.tls is False
    assert settings.connection_timeout_seconds == 2.0
    assert settings.events_exchange == "discordia.events"
    assert settings.revocation_queue_name == "discordia.communications.revocations.local"
    assert settings.events_queue_name == "discordia.communications.events"
    assert "test_password" not in repr(settings)

    with pytest.raises(ValidationError):
        RabbitMQSettings(host="rabbitmq.local", user="test_user")


def test_settings_reads_rabbitmq_and_outbox_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    values = {
        "MONGODB_HOST": "localhost",
        "MONGODB_PORT": "27017",
        "MONGODB_NAME": "test_db",
        "MONGODB_USER": "test_user",
        "MONGODB_PASSWORD": "test_password",
        "RABBITMQ_HOST": "broker.local",
        "RABBITMQ_PORT": "5673",
        "RABBITMQ_USER": "rabbit_user",
        "RABBITMQ_PASSWORD": "rabbit_password",
        "RABBITMQ_VIRTUAL_HOST": "/vhost",
        "RABBITMQ_TLS": "true",
        "RABBITMQ_CONNECTION_TIMEOUT_SECONDS": "3.5",
        "RABBITMQ_EVENTS_EXCHANGE": "custom.events",
        "RABBITMQ_REVOCATION_QUEUE_NAME": "communications.blue.revocations",
        "RABBITMQ_EVENTS_QUEUE_NAME": "communications.blue.events",
        "OUTBOX_POLL_INTERVAL_SECONDS": "0.5",
        "OUTBOX_LEASE_DURATION_SECONDS": "15",
        "OUTBOX_BATCH_SIZE": "25",
        "OUTBOX_MAX_ATTEMPTS": "3",
    }
    for name, value in values.items():
        monkeypatch.setenv(name, value)

    settings = Settings(_env_file=None)

    assert settings.rabbitmq is not None
    assert settings.rabbitmq.host == "broker.local"
    assert settings.rabbitmq.port == 5673
    assert settings.rabbitmq.user == "rabbit_user"
    assert settings.rabbitmq.password.get_secret_value() == "rabbit_password"
    assert settings.rabbitmq.virtual_host == "/vhost"
    assert settings.rabbitmq.tls is True
    assert settings.rabbitmq.connection_timeout_seconds == 3.5
    assert settings.rabbitmq.events_exchange == "custom.events"
    assert settings.rabbitmq.revocation_queue_name == "communications.blue.revocations"
    assert settings.rabbitmq.events_queue_name == "communications.blue.events"

    assert settings.outbox.poll_interval_seconds == 0.5
    assert settings.outbox.lease_duration_seconds == 15
    assert settings.outbox.batch_size == 25
    assert settings.outbox.max_attempts == 3


def test_production_settings_reject_local_dependency_fallbacks() -> None:
    with pytest.raises(ValidationError, match="Production Communications configuration"):
        Settings(
            _env_file=None,
            environment="production",
            mongodb=MongoSettings(
                host="mongo",
                port=27017,
                name="discordia_communications",
                user="runtime",
                password="runtime-password",
            ),
        )


def test_production_settings_require_external_dependencies() -> None:
    settings = Settings(
        _env_file=None,
        environment="production",
        mongodb=MongoSettings(
            host="mongo",
            port=27017,
            name="discordia_communications",
            user="runtime",
            password="runtime-password",
            replica_set="communications-rs",
            direct_connection=False,
        ),
        rabbitmq=RabbitMQSettings(
            host="rabbitmq",
            user="communications",
            password="rabbit-password",
        ),
        servers=ServersSettings(
            base_url="https://servers.internal",
            service_credential="service-token",
        ),
        gateway={"service_credential": "gateway-token"},
        internal_service=InternalServiceIngressSettings(credential="internal-token"),
        users={"base_url": "https://users.internal"},
    )

    assert settings.environment == "production"


def test_production_settings_require_users_for_presence() -> None:
    with pytest.raises(ValidationError, match="USERS_BASE_URL"):
        Settings(
            _env_file=None,
            environment="production",
            mongodb=MongoSettings(
                host="mongo",
                port=27017,
                name="discordia_communications",
                user="runtime",
                password="runtime-password",
                replica_set="communications-rs",
            ),
            rabbitmq=RabbitMQSettings(host="rabbitmq", user="communications", password="password"),
            servers=ServersSettings(
                base_url="https://servers.internal", service_credential="token"
            ),
            gateway={"service_credential": "gateway-token"},
            internal_service=InternalServiceIngressSettings(credential="internal-token"),
        )


def test_production_settings_require_internal_service_credential() -> None:
    with pytest.raises(ValidationError, match="INTERNAL_SERVICE_CREDENTIAL"):
        Settings(
            _env_file=None,
            environment="production",
            mongodb=MongoSettings(
                host="mongo",
                port=27017,
                name="discordia_communications",
                user="runtime",
                password="runtime-password",
                replica_set="communications-rs",
            ),
            rabbitmq=RabbitMQSettings(
                host="rabbitmq",
                user="communications",
                password="rabbit-password",
            ),
            servers=ServersSettings(
                base_url="https://servers.internal",
                service_credential="service-token",
            ),
            gateway={"service_credential": "gateway-token"},
            internal_service=InternalServiceIngressSettings(credential=""),
        )


def test_outbox_settings_defaults() -> None:
    settings = OutboxSettings()
    assert settings.poll_interval_seconds == 30.0
    assert settings.lease_duration_seconds == 30.0
    assert settings.batch_size == 50
    assert settings.max_attempts == 5


def test_servers_settings_defaults() -> None:
    settings = ServersSettings()
    assert settings.base_url is None
    assert settings.channel_access_path == "/internal/v1/channel-access-decisions"
    assert settings.service_auth_header == "X-Service-Authorization"
    assert settings.service_credential == ""
    assert settings.timeout_seconds == 2.0


def test_servers_settings_from_env(monkeypatch: pytest.MonkeyPatch) -> None:
    values = {
        "MONGODB_HOST": "localhost",
        "MONGODB_PORT": "27017",
        "MONGODB_NAME": "test_db",
        "MONGODB_USER": "test_user",
        "MONGODB_PASSWORD": "test_password",
        "SERVERS_BASE_URL": "http://custom-servers:9000",
        "SERVERS_CHANNEL_ACCESS_PATH": "/v1/access",
        "SERVERS_SERVICE_AUTH_HEADER": "X-Custom-Auth",
        "SERVERS_SERVICE_CREDENTIAL": "secret-credential",
        "SERVERS_TIMEOUT_SECONDS": "5.5",
    }
    for name, value in values.items():
        monkeypatch.setenv(name, value)

    settings = Settings(_env_file=None)
    assert settings.servers.base_url == "http://custom-servers:9000"
    assert settings.servers.channel_access_path == "/v1/access"
    assert settings.servers.service_auth_header == "X-Custom-Auth"
    assert settings.servers.service_credential == "secret-credential"
    assert settings.servers.timeout_seconds == 5.5


def test_presence_idle_timeout_is_positive_and_configurable(settings, monkeypatch):
    assert settings.presence_idle_timeout_seconds == 300
    monkeypatch.setenv("PRESENCE_IDLE_TIMEOUT_SECONDS", "60")
    configured = Settings(_env_file=None, mongodb=settings.mongodb)
    assert configured.presence_idle_timeout_seconds == 60
    monkeypatch.setenv("PRESENCE_IDLE_TIMEOUT_SECONDS", "0")
    with pytest.raises(ValidationError):
        Settings(_env_file=None, mongodb=settings.mongodb)
