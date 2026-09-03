from pydantic import BaseModel, Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy.engine import URL


class DatabaseSettings(BaseModel):
    """PostgreSQL connection settings."""

    host: str
    port: int = Field(ge=1, le=65535)
    name: str
    user: str
    password: SecretStr

    @property
    def url(self) -> URL:
        """Build a safely encoded async SQLAlchemy URL."""
        return URL.create(
            drivername="postgresql+asyncpg",
            username=self.user,
            password=self.password.get_secret_value(),
            host=self.host,
            port=self.port,
            database=self.name,
        )


class HealthSettings(BaseModel):
    """Health-check settings."""

    readiness_timeout_seconds: float = Field(default=2.0, gt=0, le=10)


class DatabaseMigrationCredentials(BaseSettings):
    """Database credentials used only by migration processes."""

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
    """Application settings loaded from the environment."""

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
