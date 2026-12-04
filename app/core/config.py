"""Load typed application, MongoDB, migration, and health configuration."""

from typing import Literal

from pydantic import AliasChoices, BaseModel, Field, SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from app.integrations.datadog import DatadogSettings
from app.modules.attachments.storage import StorageSettings


class MongoTopologySettings(BaseModel):
    """Describe the MongoDB topology and bounded client resource settings."""

    host: str = Field(min_length=1)
    port: int = Field(ge=1, le=65535)
    name: str = Field(min_length=1)
    auth_source: str | None = None
    replica_set: str | None = None
    direct_connection: bool = False
    tls: bool = False
    server_selection_timeout_seconds: float = Field(default=5.0, gt=0, le=60)
    connect_timeout_seconds: float = Field(default=5.0, gt=0, le=60)
    socket_timeout_seconds: float = Field(default=5.0, gt=0, le=60)
    max_pool_size: int = Field(default=10, ge=1, le=1000)
    wait_queue_timeout_seconds: float = Field(default=5.0, gt=0, le=60)


class MongoSettings(MongoTopologySettings):
    """Describe the runtime MongoDB identity and connection owned by the service."""

    user: str = Field(min_length=1)
    password: SecretStr


class HealthSettings(BaseModel):
    """Configure bounded checks of external readiness dependencies."""

    readiness_timeout_seconds: float = Field(default=2.0, gt=0, le=10)


class LoggingSettings(BaseSettings):
    """Read ``LOG_LEVEL`` before the rest of the configuration is resolved.

    Logging is configured when ``app.main`` is imported, so Uvicorn's first lines
    already use the JSON format, while ``Settings`` is only built inside the
    lifespan. An unknown level stops the import, and therefore the process, with
    the same validation error as any other invalid setting. Names are uppercase
    only; ``CRITICAL`` is not offered because nothing in the service logs above
    ``ERROR``.
    """

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    log_level: Literal["DEBUG", "INFO", "WARNING", "ERROR"] = "INFO"


class GatewayIngressSettings(BaseSettings):
    """Protect public Render backends from requests that bypass Kong."""

    model_config = SettingsConfigDict(env_prefix="GATEWAY_", extra="ignore")

    header_name: str = Field(
        default="X-Discordia-Gateway-Authorization",
        pattern=r"^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$",
    )
    service_credential: SecretStr = SecretStr("")


class InternalServiceIngressSettings(BaseSettings):
    """Authenticate internal service calls independently from public Gateway traffic.

    Notifications and Servers use the internal credential for exact message metadata
    contracts, while the Gateway credential protects public API ingress. An empty
    internal credential must reject every request; production startup also rejects
    that configuration so a missing deployment mapping cannot expose either decision.
    """

    model_config = SettingsConfigDict(env_prefix="INTERNAL_SERVICE_", extra="ignore")

    auth_header: str = Field(
        default="X-Service-Authorization",
        pattern=r"^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$",
    )
    credential: SecretStr = SecretStr("")


class MongoMigrationSettings(BaseSettings):
    """Load topology plus the elevated identity used only by migrations."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    mongodb_host: str = Field(min_length=1)
    mongodb_port: int = Field(ge=1, le=65535)
    mongodb_name: str = Field(min_length=1)
    mongodb_auth_source: str | None = None
    mongodb_replica_set: str | None = None
    mongodb_direct_connection: bool = False
    mongodb_tls: bool = False
    mongodb_server_selection_timeout_seconds: float = Field(default=5.0, gt=0, le=60)
    mongodb_connect_timeout_seconds: float = Field(default=5.0, gt=0, le=60)
    mongodb_socket_timeout_seconds: float = Field(default=5.0, gt=0, le=60)
    mongodb_max_pool_size: int = Field(default=10, ge=1, le=1000)
    mongodb_wait_queue_timeout_seconds: float = Field(default=5.0, gt=0, le=60)
    mongodb_migration_user: str = Field(min_length=1)
    mongodb_migration_password: SecretStr

    def to_mongo_settings(self) -> MongoSettings:
        """Return client settings without reading or requiring runtime credentials."""
        return MongoSettings(
            host=self.mongodb_host,
            port=self.mongodb_port,
            name=self.mongodb_name,
            auth_source=self.mongodb_auth_source,
            replica_set=self.mongodb_replica_set,
            direct_connection=self.mongodb_direct_connection,
            tls=self.mongodb_tls,
            server_selection_timeout_seconds=(self.mongodb_server_selection_timeout_seconds),
            connect_timeout_seconds=self.mongodb_connect_timeout_seconds,
            socket_timeout_seconds=self.mongodb_socket_timeout_seconds,
            max_pool_size=self.mongodb_max_pool_size,
            wait_queue_timeout_seconds=self.mongodb_wait_queue_timeout_seconds,
            user=self.mongodb_migration_user,
            password=self.mongodb_migration_password,
        )


class RabbitMQSettings(BaseModel):
    """Validate one broker identity used by three distinct runtime responsibilities.

    Domain-event publication, revocation consumption, and realtime fan-out use separate
    connections so failure or channel closure in one path cannot silently interrupt
    another. Exchange names are configurable because every publisher and consumer must
    agree on topology, while bounded connection and confirmation timeouts prevent
    readiness or a WebSocket command from waiting indefinitely. The password remains a
    ``SecretStr`` and is revealed only inside the RabbitMQ adapters.
    """

    host: str = Field(min_length=1)
    port: int = Field(default=5672, ge=1, le=65535)
    user: str = Field(min_length=1)
    password: SecretStr
    virtual_host: str = Field(default="/")
    tls: bool = False
    connection_timeout_seconds: float = Field(default=2.0, gt=0, le=60)
    events_exchange: str = Field(default="discordia.events", min_length=1)
    events_queue_name: str = Field(
        default="discordia.communications.events",
        min_length=1,
    )
    revocation_queue_name: str = Field(
        default="discordia.communications.revocations.local",
        min_length=1,
    )
    fanout_exchange: str = Field(default="discordia.realtime", min_length=1)
    fanout_publish_timeout_seconds: float = Field(default=2.0, gt=0, le=30)


class OutboxSettings(BaseModel):
    """Configure the safety sweep and leasing of the transactional outbox worker.

    A committed outbox insert wakes the worker, so ``poll_interval_seconds`` only
    bounds how long a row with a missed signal, written by another process, or
    left by a crashed lease can wait.
    """

    poll_interval_seconds: float = Field(default=30.0, gt=0, le=60)
    lease_duration_seconds: float = Field(default=30.0, gt=0, le=300)
    batch_size: int = Field(default=50, ge=1, le=500)
    max_attempts: int = Field(default=5, ge=1, le=20)


class ServersSettings(BaseModel):
    """Describe external Servers service communication settings."""

    base_url: str | None = None
    channel_access_path: str = Field(default="/internal/v1/channel-access-decisions", min_length=1)
    service_auth_header: str = Field(default="X-Service-Authorization", min_length=1)
    service_credential: str = Field(default="")
    timeout_seconds: float = Field(default=2.0, gt=0, le=30)


class UsersSettings(BaseModel):
    """Configure Users' internal directory and presence-preference endpoint."""

    base_url: str | None = None
    timeout_seconds: float = Field(default=2.0, gt=0, le=30)


class ResilienceSettings(BaseModel):
    """Bound how hard Communications insists on an idempotent inter-service read.

    One policy covers every decision read sent to Servers and Users. A transient
    failure (connection error, timeout, or HTTP 502/503/504) is retried with
    exponential backoff and jitter, at most ``retry_max_attempts`` attempts in
    total and never past ``retry_budget_seconds`` for the whole call, so a retry
    cannot hold a WebSocket command or HTTP request much longer than the single
    timeout it replaced. A dependency whose own timeout is longer than the budget
    uses that timeout as its budget, so one attempt is never cut short.
    ``retry_max_attempts=1`` disables retries.

    Each dependency also has a circuit breaker: after
    ``breaker_failure_threshold`` consecutive transient failures it rejects calls
    without sending them for ``breaker_open_seconds``, then admits one probe.
    Rejected calls take the same fail-closed path as an unreachable dependency;
    no setting here can turn an outage into a grant.
    """

    retry_max_attempts: int = Field(default=3, ge=1, le=5)
    retry_base_delay_seconds: float = Field(default=0.1, gt=0, le=5)
    retry_max_delay_seconds: float = Field(default=1.0, gt=0, le=10)
    retry_budget_seconds: float = Field(default=4.0, gt=0, le=30)
    breaker_failure_threshold: int = Field(default=5, ge=1, le=100)
    breaker_open_seconds: float = Field(default=10.0, gt=0, le=300)

    @model_validator(mode="after")
    def validate_delay_bounds(self) -> "ResilienceSettings":
        """Reject a backoff ceiling below the first delay it is meant to cap."""
        if self.retry_max_delay_seconds < self.retry_base_delay_seconds:
            raise ValueError(
                "RESILIENCE_RETRY_MAX_DELAY_SECONDS must be at least "
                "RESILIENCE_RETRY_BASE_DELAY_SECONDS"
            )
        return self


class Settings(BaseSettings):
    """Compose runtime application settings from nested environment variables."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        env_nested_delimiter="_",
        env_nested_max_split=1,
        case_sensitive=False,
        extra="ignore",
    )

    datadog: DatadogSettings = Field(default_factory=DatadogSettings)

    environment: str = Field(
        default="development",
        min_length=1,
        validation_alias=AliasChoices("DISCORDIA_ENVIRONMENT", "ENVIRONMENT"),
    )
    mongodb: MongoSettings
    cloudinary_cloud_name: str = ""
    cloudinary_api_key: SecretStr = SecretStr("")
    cloudinary_api_secret: SecretStr = SecretStr("")
    cdn_upload_url: str = ""
    cdn_upload_credential: SecretStr = SecretStr("")
    gateway: GatewayIngressSettings = Field(default_factory=GatewayIngressSettings)
    internal_service: InternalServiceIngressSettings = Field(
        default_factory=InternalServiceIngressSettings
    )
    health: HealthSettings = Field(default_factory=HealthSettings)
    rabbitmq: RabbitMQSettings | None = None
    outbox: OutboxSettings = Field(default_factory=OutboxSettings)
    servers: ServersSettings = Field(default_factory=ServersSettings)
    users: UsersSettings = Field(default_factory=UsersSettings)
    resilience: ResilienceSettings = Field(default_factory=ResilienceSettings)
    presence_idle_timeout_seconds: int = Field(default=300, gt=0)

    @property
    def attachment_storage(self) -> StorageSettings:
        """Resolve one validated storage group for the process composition root."""
        return StorageSettings(
            cloud_name=self.cloudinary_cloud_name,
            api_key=self.cloudinary_api_key,
            api_secret=self.cloudinary_api_secret,
            upload_url=self.cdn_upload_url,
            upload_credential=self.cdn_upload_credential,
        )

    @model_validator(mode="after")
    def validate_production_dependencies(self) -> "Settings":
        """Reject local dependency fallbacks in a production process."""
        self.datadog.validate_environment(self.environment)
        self.attachment_storage.validate_environment(self.environment)
        if self.environment.casefold() not in {"production", "render"}:
            return self

        missing: list[str] = []
        if self.mongodb.replica_set is None:
            missing.append("MONGODB_REPLICA_SET")
        if self.mongodb.direct_connection:
            missing.append("MONGODB_DIRECT_CONNECTION=false")
        if self.rabbitmq is None:
            missing.append("RABBITMQ_HOST/RABBITMQ_USER/RABBITMQ_PASSWORD")
        if not self.servers.base_url:
            missing.append("SERVERS_BASE_URL")
        if not self.servers.service_credential:
            missing.append("SERVERS_SERVICE_CREDENTIAL")
        if not self.users.base_url:
            missing.append("USERS_BASE_URL")
        if not self.gateway.service_credential.get_secret_value():
            missing.append("GATEWAY_SERVICE_CREDENTIAL")
        if not self.internal_service.credential.get_secret_value():
            missing.append("INTERNAL_SERVICE_CREDENTIAL")

        if missing:
            raise ValueError(
                "Production Communications configuration is incomplete: " + ", ".join(missing)
            )
        return self
