"""Load typed application, database, authentication, and health configuration."""

from pathlib import Path
from typing import Annotated

from pydantic import BaseModel, Field, SecretStr, StringConstraints
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy.engine import URL

PostgresRoleName = Annotated[
    str,
    StringConstraints(pattern=r"^[a-z_][a-z0-9_]{0,62}$"),
]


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


class AuthenticationSettings(BaseModel):
    """Define session-token policy and locate the Users-owned signing key."""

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
    """Compose application settings from nested environment variables."""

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
    health: HealthSettings = Field(default_factory=HealthSettings)
