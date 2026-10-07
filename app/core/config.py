"""Load typed application, database, migration, health, and service configuration."""

import re
from typing import Annotated

from pydantic import (
    AliasChoices,
    AnyHttpUrl,
    BaseModel,
    Field,
    HttpUrl,
    SecretStr,
    StringConstraints,
    field_validator,
    model_validator,
)
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy.engine import URL

PostgresRoleName = Annotated[
    str,
    StringConstraints(pattern=r"^[a-z_][a-z0-9_]{0,62}$"),
]

_HTTP_TOKEN_PATTERN = re.compile(r"^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$")


class DatabaseSettings(BaseModel):
    """Describe the runtime PostgreSQL connection owned by this service."""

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
        """Build an encoded async SQLAlchemy URL from structured credentials."""
        return URL.create(
            drivername="postgresql+asyncpg",
            username=self.user,
            password=self.password.get_secret_value(),
            host=self.host,
            port=self.port,
            database=self.name,
        )


class HealthSettings(BaseModel):
    """Configure bounded checks of external readiness dependencies."""

    readiness_timeout_seconds: float = Field(default=2.0, gt=0, le=10)


class InternalServiceSettings(BaseModel):
    """Authenticate approved service callers of the internal read-only API.

    The header name is constrained to the HTTP token grammar so it cannot
    change the meaning of a request or create an invalid header. The
    credential remains a ``SecretStr`` so normal model representations cannot
    disclose it; callers compare it without logging either side.
    """

    service_auth_header: str = Field(default="X-Service-Authorization", min_length=1)
    service_credential: SecretStr

    @field_validator("service_auth_header")
    @classmethod
    def auth_header_must_be_an_http_token(cls, value: str) -> str:
        if _HTTP_TOKEN_PATTERN.fullmatch(value) is None:
            raise ValueError("Internal service auth header must be an HTTP token")
        return value

    @field_validator("service_credential")
    @classmethod
    def credential_must_be_nonblank_and_single_line(cls, value: SecretStr) -> SecretStr:
        credential = value.get_secret_value()
        if (
            not credential.strip()
            or not credential.isascii()
            or "\r" in credential
            or "\n" in credential
        ):
            raise ValueError("Internal service credential must be nonblank, ASCII, and CR/LF-free")
        return value


class GatewayIngressSettings(BaseSettings):
    """Protect public Render backends from requests that bypass Kong."""

    model_config = SettingsConfigDict(env_prefix="GATEWAY_", extra="ignore")

    header_name: str = Field(
        default="X-Discordia-Gateway-Authorization",
        pattern=r"^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$",
    )
    service_credential: SecretStr = SecretStr("")


class InvitationSettings(BaseModel):
    """Select the client landing page without trusting request routing headers.

    Omission disables only new link creation, preserving existing deployments and
    metadata/revocation access. HTTPS protects shared links; HTTP is accepted only
    for loopback development. A query or fragment would make bearer placement
    ambiguous, and URL credentials must never become part of a shared invitation.
    """

    landing_url: HttpUrl | None = None

    @field_validator("landing_url")
    @classmethod
    def validate_landing_url(cls, value: HttpUrl | None) -> HttpUrl | None:
        if value is not None and (
            value.username is not None
            or value.password is not None
            or value.query is not None
            or value.fragment is not None
            or (value.scheme != "https" and value.host not in {"localhost", "127.0.0.1", "[::1]"})
        ):
            raise ValueError(
                "Invitation landing URL requires HTTPS and no credentials/query/fragment"
            )
        return value


class CloudinarySettings(BaseModel):
    """Credentials for the preferred server icon object store."""

    cloud_name: str = Field(min_length=1)
    api_key: SecretStr
    api_secret: SecretStr

    @field_validator("cloud_name")
    @classmethod
    def cloud_name_must_be_nonblank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Cloudinary cloud name must not be blank")
        return value.strip()

    @field_validator("api_key", "api_secret")
    @classmethod
    def credential_must_be_nonblank(cls, value: SecretStr) -> SecretStr:
        if not value.get_secret_value().strip():
            raise ValueError("Cloudinary credentials must not be blank")
        return value


class RabbitMqSettings(BaseModel):
    """Configure durable community event publication and deletion receipts.

    An absent broker leaves committed membership, permission, and deletion intent in
    PostgreSQL's outbox. Once configured, the publisher retries each stable event ID;
    the consumer also receives deletion acknowledgements from the two data owners.
    """

    host: str = Field(min_length=1)
    port: int = Field(default=5672, ge=1, le=65535)
    user: str = Field(min_length=1)
    password: SecretStr
    virtual_host: str = "/"
    events_exchange: str = Field(default="discordia.events", min_length=1)
    connection_timeout_seconds: float = Field(default=2.0, gt=0, le=30)
    publish_timeout_seconds: float = Field(default=2.0, gt=0, le=30)
    poll_interval_seconds: float = Field(default=1.0, gt=0, le=30)


class DatabaseMigrationSettings(BaseSettings):
    """Load only the address and elevated identity required by Alembic."""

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
        """Build the encoded Alembic URL without loading runtime credentials."""
        return URL.create(
            drivername="postgresql+asyncpg",
            username=self.database_migration_user,
            password=self.database_migration_password.get_secret_value(),
            host=self.database_host,
            port=self.database_port,
            database=self.database_name,
        )


class Settings(BaseSettings):
    """Compose application settings from nested environment variables.

    ``internal`` is optional only for programmatic callers that construct
    database and health settings without running the internal provider. The
    provider authentication dependency rejects an omitted configuration, and
    the Compose contract requires the credential for the deployed API.
    """

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        env_nested_delimiter="_",
        env_nested_max_split=1,
        case_sensitive=False,
        extra="ignore",
    )

    environment: str = Field(
        default="development",
        min_length=1,
        validation_alias=AliasChoices("DISCORDIA_ENVIRONMENT", "ENVIRONMENT"),
    )
    database: DatabaseSettings
    gateway: GatewayIngressSettings = Field(default_factory=GatewayIngressSettings)
    health: HealthSettings = Field(default_factory=HealthSettings)
    internal: InternalServiceSettings | None = None
    invitations: InvitationSettings = Field(default_factory=InvitationSettings)
    rabbitmq: RabbitMqSettings | None = None
    cloudinary: CloudinarySettings | None = None
    cdn_upload_url: AnyHttpUrl | None = None
    cdn_public_url: AnyHttpUrl | None = None
    cdn_upload_credential: SecretStr | None = None

    @field_validator("cloudinary", mode="before")
    @classmethod
    def empty_cloudinary_configuration_is_disabled(cls, value):
        if (
            isinstance(value, dict)
            and value
            and all(
                item is None
                or (isinstance(item, str) and not item.strip())
                or (isinstance(item, SecretStr) and not item.get_secret_value().strip())
                for item in value.values()
            )
        ):
            return None
        return value

    @field_validator("cdn_upload_url", "cdn_public_url")
    @classmethod
    def local_cdn_url_must_be_safe(cls, value: AnyHttpUrl | None) -> AnyHttpUrl | None:
        if value is None:
            return None
        local_host = value.host in {"localhost", "127.0.0.1", "[::1]"} or (
            "." not in value.host and re.fullmatch(r"[A-Za-z0-9-]+", value.host) is not None
        )
        if (
            value.username is not None
            or value.password is not None
            or value.query is not None
            or value.fragment is not None
            or (value.scheme != "https" and not local_host)
        ):
            raise ValueError(
                "Local CDN URLs must omit credentials, queries, and fragments; "
                "HTTP URLs need a local host"
            )
        return value

    @field_validator("cdn_upload_credential")
    @classmethod
    def local_cdn_credential_must_be_nonblank(cls, value: SecretStr | None) -> SecretStr | None:
        if value is not None and (
            not value.get_secret_value().strip()
            or "\r" in value.get_secret_value()
            or "\n" in value.get_secret_value()
        ):
            raise ValueError("Local CDN credential must be nonblank and single-line")
        return value

    @model_validator(mode="after")
    def validate_runtime_credentials(self) -> "Settings":
        """Validate production ingress and keep each icon provider configuration complete."""
        if (
            self.environment.casefold() in {"production", "render"}
            and not self.gateway.service_credential.get_secret_value()
        ):
            raise ValueError("Production Servers requires GATEWAY_SERVICE_CREDENTIAL")
        local_cdn_values = (
            self.cdn_upload_url,
            self.cdn_public_url,
            self.cdn_upload_credential,
        )
        if any(value is not None for value in local_cdn_values) and not all(
            value is not None for value in local_cdn_values
        ):
            raise ValueError("Local CDN configuration requires all three CDN_* values")
        if self.environment.casefold() in {"production", "render"} and all(
            value is not None for value in local_cdn_values
        ):
            raise ValueError("Local CDN server icon storage is unavailable in production")
        return self
