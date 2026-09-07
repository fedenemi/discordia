"""Load typed application, database, migration, and health configuration."""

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
    health: HealthSettings = Field(default_factory=HealthSettings)
