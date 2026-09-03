"""Load typed application, database, migration, and health configuration."""

from pydantic import BaseModel, Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy.engine import URL


class DatabaseSettings(BaseModel):
    """Describe the runtime PostgreSQL connection owned by this service."""

    host: str
    port: int = Field(ge=1, le=65535)
    name: str
    user: str
    password: SecretStr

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


class DatabaseMigrationCredentials(BaseSettings):
    """Load the elevated database identity reserved for migration processes."""

    model_config = SettingsConfigDict(
        env_prefix="DATABASE_MIGRATION_",
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    user: str
    password: SecretStr

    def apply_to(self, database: DatabaseSettings) -> DatabaseSettings:
        """Replace runtime credentials while preserving the database address."""
        return database.model_copy(
            update={
                "user": self.user,
                "password": self.password,
            }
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
