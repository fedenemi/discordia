"""Define and validate the Users service's runtime configuration.

The settings classes in this module read environment variables for PostgreSQL,
connection pooling, authentication, protected recovery work, avatar storage, the
log level, and optional tracing.
Validation happens during application startup so missing secrets or invalid resource
limits stop the service before it accepts requests. Other modules receive these
typed settings instead of reading environment variables themselves.
"""

import base64
import binascii
import re
from ipaddress import IPv4Address
from pathlib import Path
from typing import Annotated, Literal

from pydantic import (
    AliasChoices,
    AnyHttpUrl,
    BaseModel,
    Field,
    SecretStr,
    StringConstraints,
    field_validator,
    model_validator,
)
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy.engine import URL

from app.modules.identity.metrics.embed import SecureEmbedSettings as DatadogSettings

PostgresRoleName = Annotated[
    str,
    StringConstraints(pattern=r"^[a-z_][a-z0-9_]{0,62}$"),
]


class DatabaseSettings(BaseModel):
    """Keep runtime credentials, pool bounds, and timeouts in one validated contract."""

    host: str
    port: int = Field(ge=1, le=65535)
    name: str
    user: str
    password: SecretStr
    pool_size: int = Field(default=5, ge=1, le=20)
    max_overflow: int = Field(default=5, ge=0, le=20)
    pool_timeout_seconds: float = Field(default=5.0, gt=0, le=30)
    connect_timeout_seconds: float = Field(default=5.0, gt=0, le=30)

    @property
    def url(self) -> URL:
        """Let SQLAlchemy encode credentials safely instead of interpolating a URL string."""
        return URL.create(
            drivername="postgresql+asyncpg",
            username=self.user,
            password=self.password.get_secret_value(),
            host=self.host,
            port=self.port,
            database=self.name,
        )


class HealthSettings(BaseModel):
    """Prevent an unavailable database from making readiness probes wait indefinitely."""

    readiness_timeout_seconds: float = Field(default=2.0, gt=0, le=10)


class LoggingSettings(BaseSettings):
    """Choose how much of this service's own activity reaches the JSON log stream.

    ``LOG_LEVEL`` is read on its own, before the full settings object exists, because
    logging must be configured when the process starts: Uvicorn writes its first
    lines before the application lifespan validates the database and key settings.
    An unknown level fails that first validation instead of silently falling back,
    and a blank value means the default so an unset Compose mapping stays valid.
    """

    model_config = SettingsConfigDict(
        env_prefix="LOG_",
        env_file=".env",
        env_file_encoding="utf-8",
        env_ignore_empty=True,
        extra="ignore",
    )

    level: Literal["DEBUG", "INFO", "WARNING", "ERROR"] = "INFO"

    @field_validator("level", mode="before")
    @classmethod
    def accept_any_letter_case(cls, value: object) -> object:
        """Let ``info`` and `` INFO `` name the same level as ``INFO``."""
        return value.strip().upper() if isinstance(value, str) else value


class TelemetrySettings(BaseSettings):
    """Turn OpenTelemetry tracing on only when an OTLP endpoint is configured.

    The names are the standard OpenTelemetry environment variables, so the same
    deployment values work for every Discordia service and for any OTLP backend.
    Users reads only the two it must decide on: the endpoint is the on/off switch,
    and the service name needs a Discordia default. The SDK reads every other
    ``OTEL_*`` variable itself (headers, sampler, timeouts) from the process
    environment. That is why this class neither loads ``.env`` nor belongs to
    :class:`Settings`, which does: a value present only in that file would enable
    tracing here while the exporter could not see it. The endpoint is kept as
    plain text and never validated through Pydantic's input-echoing errors,
    because a collector URL may embed a credential.
    """

    model_config = SettingsConfigDict(env_prefix="OTEL_", env_ignore_empty=True, extra="ignore")

    exporter_otlp_endpoint: str = ""
    service_name: str = "discordia-users"

    @field_validator("service_name", mode="before")
    @classmethod
    def default_blank_service_name(cls, value: object) -> object:
        """Keep the Discordia name when a deployment maps the variable to nothing."""
        return "discordia-users" if isinstance(value, str) and not value.strip() else value

    @property
    def enabled(self) -> bool:
        """Report whether an exporter may be created; blank means no telemetry I/O."""
        return bool(self.exporter_otlp_endpoint.strip())


class GatewayIngressSettings(BaseSettings):
    """Protect public Render backends from requests that bypass Kong."""

    model_config = SettingsConfigDict(env_prefix="GATEWAY_", extra="ignore")

    header_name: str = Field(
        default="X-Discordia-Gateway-Authorization",
        pattern=r"^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$",
    )
    service_credential: SecretStr = SecretStr("")


class InternalServiceSettings(BaseSettings):
    """Authenticate private policy calls independently of public Gateway ingress."""

    model_config = SettingsConfigDict(env_prefix="INTERNAL_SERVICE_", extra="ignore")

    auth_header: str = Field(
        default="X-Service-Authorization",
        pattern=r"^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$",
    )
    credential: SecretStr = SecretStr("")


class AuthenticationSettings(BaseModel):
    """Constrain token lifetimes, hashing pressure, and Users' signing authority.

    Access tokens remain short lived and sessions have a fixed upper bound. The private
    key path belongs only to Users, while Gateway receives public verification material.
    Cookie origin configuration is kept beside the cookie policy because an empty list
    must fail browser refresh and logout closed rather than silently disabling CSRF
    protection.
    """

    private_key_path: Path = Path("../discordia-infra/.secrets/auth/users/private.pem")
    key_id: Annotated[
        str,
        StringConstraints(pattern=r"^[A-Za-z0-9._-]{1,64}$"),
    ] = "discordia-local-1"

    issuer: str = Field(default="discordia-users", min_length=1, max_length=200)
    audience: str = Field(default="discordia-api", min_length=1, max_length=200)
    access_token_ttl_seconds: int = Field(default=900, ge=60, le=900)
    session_ttl_seconds: int = Field(default=604800, ge=900, le=604800)
    clock_skew_seconds: int = Field(default=30, ge=0, le=60)
    password_verify_concurrency: int = Field(default=2, ge=1, le=8)
    refresh_cookie_name: str = Field(
        default="discordia_refresh",
        pattern=r"^[A-Za-z0-9_-]{1,64}$",
    )
    refresh_cookie_secure: bool = True
    refresh_cookie_allowed_origins: tuple[AnyHttpUrl, ...] = ()

    @field_validator("refresh_cookie_allowed_origins")
    @classmethod
    def require_origin_only_urls(
        cls,
        origins: tuple[AnyHttpUrl, ...],
    ) -> tuple[AnyHttpUrl, ...]:
        """Reject paths or credentials so comparisons represent exact web origins."""
        for origin in origins:
            if (
                origin.path not in (None, "", "/")
                or origin.query is not None
                or origin.fragment is not None
                or origin.username is not None
                or origin.password is not None
            ):
                raise ValueError("allowed origins must contain only scheme, host, and port")
        return origins

    @property
    def refresh_cookie_allowed_origin_values(self) -> frozenset[str]:
        """Normalize Pydantic's root slash for exact Origin-header comparison."""
        return frozenset(
            str(origin).removesuffix("/") for origin in self.refresh_cookie_allowed_origins
        )


class GoogleSettings(BaseModel):
    """Opt into Google proof verification using one public Web OAuth client ID.

    Web and Android request tokens for this server audience. An empty ID disables
    federation without changing existing login. No Google API access or client
    secret is needed because Users verifies ID tokens rather than exchanging codes.
    """

    client_id: str = Field(default="", max_length=255)

    @field_validator("client_id")
    @classmethod
    def require_google_client_id(cls, value: str) -> str:
        """Reject endpoints or secrets accidentally supplied where a public ID belongs."""
        if value and re.fullmatch(r"[A-Za-z0-9_-]+\.apps\.googleusercontent\.com", value) is None:
            raise ValueError("Google client ID must be a Google OAuth application ID")
        return value


class CloudinarySettings(BaseModel):
    """Constrain the avatar storage provider's credentials and upload policy.

    Uploads accept JPEG/PNG/WebP up to 5 MiB. Credentials are optional together
    so unrelated identity operations do not depend on external storage. Socket
    deadlines stay below Gateway's five-second Users read timeout by default.
    """

    cloud_name: str = ""
    api_key: str = Field(default="", repr=False)
    api_secret: SecretStr = SecretStr("")
    upload_timeout_seconds: float = Field(default=2.0, gt=0, le=4)
    upload_concurrency: int = Field(default=2, ge=1, le=8)
    avatars_folder: str = Field(default="avatars", min_length=1, max_length=100)
    max_avatar_size_bytes: int = Field(default=5 * 1024 * 1024, gt=0, le=5 * 1024 * 1024)
    allowed_avatar_content_types: frozenset[str] = frozenset(
        {"image/jpeg", "image/png", "image/webp"}
    )

    @property
    def configured(self) -> bool:
        """Allow text profiles without storage; reject partially configured uploads.

        Validation stays outside Pydantic's input-bearing error path so a missing
        credential cannot cause a startup error to display another credential.
        No credentials disables uploads, while a partial set is a setup mistake.
        """
        values = (self.cloud_name, self.api_key, self.api_secret.get_secret_value())
        if not any(values):
            return False
        if not all(value.strip() for value in values):
            raise ValueError("Cloudinary requires all three credentials or none")
        if re.fullmatch(r"[A-Za-z0-9_-]+", self.cloud_name) is None:
            raise ValueError("Cloudinary cloud name is invalid")
        return True


class LocalCdnSettings(BaseModel):
    """Configure the development-only avatar origin without embedding a credential in URLs.

    Users sends uploads over the Compose network, while browsers fetch immutable
    images through loopback or one exact opted-in LAN address. Infra verifies
    host ownership and refreshes that address after DHCP changes; Users does not
    discover network adapters inside its container. Production must use an external provider;
    the local origin has no TLS, replication, or provider retention policy.
    """

    upload_url: AnyHttpUrl | None = None
    public_url: AnyHttpUrl | None = None
    upload_credential: SecretStr = SecretStr("")
    allowed_lan_ipv4: str = ""

    @field_validator("allowed_lan_ipv4")
    @classmethod
    def validate_lan_address(cls, value: str) -> str:
        """Allow one explicit local testing host, never an unrestricted HTTP origin.

        Infra discovers ownership on the host; Users only validates the address
        shape and exact URL match. Production rejects this opt-in separately.
        """
        if not value:
            return value
        address = IPv4Address(value)
        if (
            address.is_loopback
            or address.is_link_local
            or address.is_multicast
            or address.is_unspecified
            or address.is_reserved
        ):
            raise ValueError("CDN LAN address must be a usable unicast IPv4 address")
        return str(address)

    @property
    def configured(self) -> bool:
        """Require complete, credential-free endpoint configuration before uploads.

        Uploads use private Compose DNS while clients read through loopback or
        the exact opted-in LAN host. The opt-in cannot relax URL path, bearer,
        query or fragment checks; production rejects the local provider.
        """
        credential = self.upload_credential.get_secret_value()
        if not any((self.upload_url, self.public_url, credential)):
            return False
        if not self.upload_url or not self.public_url or not credential.strip():
            raise ValueError("Local CDN requires both URLs and an upload credential")
        if (
            self.upload_url.scheme != "http"
            or self.upload_url.path != "/"
            or self.upload_url.query
            or self.upload_url.fragment
            or self.upload_url.username
            or self.upload_url.password
            or self.public_url.scheme != "http"
            or self.public_url.host not in {"localhost", "127.0.0.1", self.allowed_lan_ipv4}
            or self.public_url.path != "/"
            or self.public_url.query
            or self.public_url.fragment
            or self.public_url.username
            or self.public_url.password
        ):
            raise ValueError("Local CDN URLs must be credential-free HTTP base URLs")
        return True


class RecoverySettings(BaseModel):
    """Keep recovery issuance inert until dedicated envelope material is valid.

    Users and Notifications must share this AES-256-GCM key, but it must not be reused
    as the access-token signing key. Validation happens only when issuance is enabled
    and outside Pydantic's input-bearing error rendering so invalid secret material is
    neither required by unrelated deployments nor reflected in startup diagnostics.
    """

    enabled: bool = False
    envelope_key_id: str = ""
    envelope_key: SecretStr = SecretStr("")

    @property
    def envelope_material(self) -> tuple[str, bytes]:
        """Validate enabled key material outside Pydantic's input-bearing error path."""
        if not self.enabled:
            raise ValueError("recovery envelope material is unavailable while recovery is disabled")
        if re.fullmatch(r"[A-Za-z0-9._-]{1,64}", self.envelope_key_id) is None:
            raise ValueError("enabled recovery requires a safe envelope key ID")
        key = _decode_recovery_envelope_key(self.envelope_key.get_secret_value())
        return self.envelope_key_id, key


class TwoFactorSettings(BaseModel):
    """Keep TOTP inactive until dedicated AES-256-GCM material is configured.

    The key protects authenticator secrets that Users must recover to verify future
    codes. It is deliberately separate from recovery envelopes and JWT signing keys,
    so compromise or rotation of one capability does not silently grant another.
    """

    enabled: bool = False
    encryption_key_id: str = ""
    encryption_key: SecretStr = SecretStr("")

    @property
    def encryption_material(self) -> tuple[str, bytes]:
        """Validate enabled key material without including its value in errors."""
        if not self.enabled:
            raise ValueError("two-factor encryption is unavailable while disabled")
        if re.fullmatch(r"[A-Za-z0-9._-]{1,64}", self.encryption_key_id) is None:
            raise ValueError("enabled two-factor authentication requires a safe key ID")
        key = _decode_aes_256_key(
            self.encryption_key.get_secret_value(),
            purpose="two-factor encryption",
        )
        return self.encryption_key_id, key


class RabbitMqSettings(BaseModel):
    """Validate the shared transport settings used by identity-event workers.

    Recovery and session-revocation workers share one concurrency-safe publisher but
    keep independent durable repositories and retry policy. The exchange must already
    exist with compatible topology; bounded connection and publish timeouts keep one
    broker outage from blocking worker shutdown indefinitely. Credentials remain
    wrapped until the adapter opens the connection.
    """

    host: str = "127.0.0.1"
    port: int = Field(default=5672, ge=1, le=65535)
    user: str = ""
    password: SecretStr = SecretStr("")
    virtual_host: str = "/"
    events_exchange: str = Field(default="discordia.events", min_length=1)
    connection_timeout_seconds: float = Field(default=2.0, gt=0, le=30)
    publish_timeout_seconds: float = Field(default=2.0, gt=0, le=30)

    @property
    def connection_parameters(self) -> dict[str, object]:
        """Return credential fields only at the adapter boundary after safe validation."""
        if not self.host.strip() or not self.user.strip():
            raise ValueError("enabled RabbitMQ publication requires a host and user")
        password = self.password.get_secret_value()
        if not password:
            raise ValueError("enabled RabbitMQ publication requires a password")
        if not self.virtual_host:
            raise ValueError("enabled RabbitMQ publication requires a virtual host")
        return {
            "host": self.host,
            "port": self.port,
            "login": self.user,
            "password": password,
            "virtualhost": self.virtual_host,
            "timeout": self.connection_timeout_seconds,
        }


class RecoveryPublisherSettings(BaseModel):
    """Bound recovery publication without coupling it to request acceptance.

    Issuance and publication use separate switches so operators can stop creating new
    recovery work while allowing already committed outbox rows to drain. A committed
    insert wakes the publisher, so ``poll_interval_seconds`` is only the safety sweep
    that recovers from a missed notification; batch size bounds one pass. Retry timing
    remains a durable outbox policy rather than a configuration-controlled guarantee.
    """

    enabled: bool = False
    poll_interval_seconds: float = Field(default=30.0, gt=0, le=60)
    batch_size: int = Field(default=10, ge=1, le=100)


class SessionRevocationPublisherSettings(BaseModel):
    """Bound asynchronous publication without weakening synchronous logout.

    Users commits session state and its outbox row in the logout transaction; Gateway
    therefore rejects new traffic without waiting for RabbitMQ. This worker exists only
    to evict connections established before that commit. A committed insert wakes it;
    ``poll_interval_seconds`` is only the safety sweep for a missed notification and
    batch size bounds one pass. Disabling the publisher leaves durable rows pending
    rather than changing the session-validity decision.
    """

    enabled: bool = False
    poll_interval_seconds: float = Field(default=30.0, gt=0, le=60)
    batch_size: int = Field(default=10, ge=1, le=100)


def _decode_recovery_envelope_key(value: str) -> bytes:
    """Decode one canonical unpadded Base64URL AES-256 key without reflecting it."""
    return _decode_aes_256_key(value, purpose="recovery envelope")


def _decode_aes_256_key(value: str, *, purpose: str) -> bytes:
    """Decode one canonical unpadded Base64URL AES key without reflecting it."""
    try:
        decoded = base64.b64decode(value + "=", altchars=b"-_", validate=True)
    except (ValueError, binascii.Error):
        raise ValueError(f"{purpose} key must be canonical unpadded Base64URL") from None
    canonical = base64.urlsafe_b64encode(decoded).rstrip(b"=").decode("ascii")
    if len(decoded) != 32 or canonical != value:
        raise ValueError(f"{purpose} key must encode exactly 32 bytes")
    return decoded


class DatabaseMigrationSettings(BaseSettings):
    """Keep elevated Alembic credentials separate from the API's runtime identity."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    database_host: str
    database_port: int = Field(ge=1, le=65535)
    database_name: str
    database_migration_user: str
    database_migration_password: SecretStr
    database_runtime_role: PostgresRoleName
    database_migration_connect_timeout_seconds: float = Field(default=5.0, gt=0, le=30)
    database_migration_statement_timeout_seconds: float = Field(default=30.0, gt=0, le=300)
    database_migration_lock_timeout_seconds: float = Field(default=5.0, gt=0, le=30)

    @property
    def url(self) -> URL:
        """Encode migration credentials only at the adapter boundary used by Alembic."""
        return URL.create(
            drivername="postgresql+asyncpg",
            username=self.database_migration_user,
            password=self.database_migration_password.get_secret_value(),
            host=self.database_host,
            port=self.database_port,
            database=self.database_name,
        )


class Settings(BaseSettings):
    """Map one environment namespace into validated database, auth, and health groups."""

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
    database: DatabaseSettings
    gateway: GatewayIngressSettings = Field(default_factory=GatewayIngressSettings)
    internal_service: InternalServiceSettings = Field(default_factory=InternalServiceSettings)
    auth: AuthenticationSettings = Field(default_factory=AuthenticationSettings)
    google: GoogleSettings = Field(default_factory=GoogleSettings)
    two_factor: TwoFactorSettings = Field(default_factory=TwoFactorSettings)
    recovery: RecoverySettings = Field(default_factory=RecoverySettings)
    rabbitmq: RabbitMqSettings = Field(default_factory=RabbitMqSettings)
    recovery_publisher: RecoveryPublisherSettings = Field(default_factory=RecoveryPublisherSettings)
    session_revocation_publisher: SessionRevocationPublisherSettings = Field(
        default_factory=SessionRevocationPublisherSettings
    )
    health: HealthSettings = Field(default_factory=HealthSettings)
    cloudinary: CloudinarySettings = Field(default_factory=CloudinarySettings)
    cdn: LocalCdnSettings = Field(default_factory=LocalCdnSettings)

    @model_validator(mode="after")
    def require_production_service_credentials(self) -> "Settings":
        """Require trusted production ingress/service calls and reject local policy.

        A public backend must authenticate Kong. Local storage and an exact LAN
        opt-in are forbidden for production/render, even when that opt-in has
        no configured provider yet, so it cannot silently enable insecure URLs.
        """
        self.datadog.validate_environment(self.environment)
        if (
            self.environment.casefold() in {"production", "render"}
            and not self.gateway.service_credential.get_secret_value()
        ):
            raise ValueError("Production Users requires GATEWAY_SERVICE_CREDENTIAL")
        if self.environment.casefold() in {"production", "render"} and self.cdn.configured:
            raise ValueError("Production Users cannot use the local CDN")
        if self.environment.casefold() in {"production", "render"} and self.cdn.allowed_lan_ipv4:
            raise ValueError("Production Users cannot allow a local LAN origin")
        if (
            self.environment.casefold() in {"production", "render"}
            and not self.internal_service.credential.get_secret_value()
        ):
            raise ValueError("Production Users requires INTERNAL_SERVICE_CREDENTIAL")
        return self
