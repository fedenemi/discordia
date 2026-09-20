"""Define and validate the Users service's runtime configuration.

The settings classes in this module read environment variables for PostgreSQL,
connection pooling, authentication, protected recovery work and avatar storage. Validation happens
during application startup so a missing secret, unsafe duration, or invalid resource
limit stops the service before it accepts requests. Other modules receive these typed
settings instead of reading environment variables themselves.
"""

import base64
import binascii
import re
from pathlib import Path
from typing import Annotated

from pydantic import (
    AnyHttpUrl,
    BaseModel,
    Field,
    SecretStr,
    StringConstraints,
    field_validator,
)
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy.engine import URL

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

class CloudinarySettings(BaseModel):
    """Constrain the avatar storage provider's credentials and upload policy.

    Formats and size mirror the platform-wide media Requisitos No Funcionales
    (JPEG/PNG/WebP, 5 MB) so the limit lives in one validated place instead of
    being repeated as a magic number where uploads are handled.
    """

    cloud_name: str = Field(min_length=1)
    api_key: str = Field(min_length=1)
    api_secret: SecretStr
    avatars_folder: str = Field(default="avatars", min_length=1, max_length=100)
    max_avatar_size_bytes: int = Field(default=5 * 1024 * 1024, gt=0, le=25 * 1024 * 1024)
    allowed_avatar_content_types: frozenset[str] = frozenset(
        {"image/jpeg", "image/png", "image/webp"}
    )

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

    database: DatabaseSettings
    auth: AuthenticationSettings = Field(default_factory=AuthenticationSettings)
    recovery: RecoverySettings = Field(default_factory=RecoverySettings)
    rabbitmq: RabbitMqSettings = Field(default_factory=RabbitMqSettings)
    recovery_publisher: RecoveryPublisherSettings = Field(default_factory=RecoveryPublisherSettings)
    health: HealthSettings = Field(default_factory=HealthSettings)
    cloudinary: CloudinarySettings
