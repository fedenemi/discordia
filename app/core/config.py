"""Load typed application, MongoDB, migration, and health configuration."""

from urllib.parse import quote_plus

from pydantic import BaseModel, Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class MongoSettings(BaseModel):
    """Describe the runtime MongoDB connection owned by this service."""

    host: str
    port: int = Field(ge=1, le=65535)
    name: str
    user: str
    password: SecretStr
    auth_source: str | None = None

    @property
    def uri(self) -> str:
        """Build an encoded URI and default authentication to the service database."""
        user = quote_plus(self.user)
        password = quote_plus(self.password.get_secret_value())
        database = quote_plus(self.name)
        auth_source = quote_plus(self.auth_source or self.name)
        return (
            f"mongodb://{user}:{password}@{self.host}:{self.port}/{database}"
            f"?authSource={auth_source}"
        )


class HealthSettings(BaseModel):
    """Configure bounded checks of external readiness dependencies."""

    readiness_timeout_seconds: float = Field(default=2.0, gt=0, le=10)


class MongoMigrationCredentials(BaseSettings):
    """Load the elevated MongoDB identity reserved for migration processes."""

    model_config = SettingsConfigDict(
        env_prefix="MONGODB_MIGRATION_",
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    user: str
    password: SecretStr

    def apply_to(self, mongodb: MongoSettings) -> MongoSettings:
        """Replace runtime credentials with database-scoped migration credentials."""
        return mongodb.model_copy(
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

    mongodb: MongoSettings
    health: HealthSettings = Field(default_factory=HealthSettings)
