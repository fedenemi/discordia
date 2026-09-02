import pytest
from pydantic import ValidationError

from app.core.config import DatabaseSettings, Settings


def test_settings_reads_nested_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DATABASE_HOST", "servers-db")
    monkeypatch.setenv("DATABASE_PORT", "5432")
    monkeypatch.setenv("DATABASE_NAME", "discordia_servers")
    monkeypatch.setenv("DATABASE_USER", "servers_service")
    monkeypatch.setenv("DATABASE_PASSWORD", "not-a-real-secret")
    monkeypatch.setenv("HEALTH_READINESS_TIMEOUT_SECONDS", "1.5")

    settings = Settings(_env_file=None)

    assert settings.database.host == "servers-db"
    assert settings.database.port == 5432
    assert settings.database.name == "discordia_servers"
    assert settings.database.user == "servers_service"
    assert settings.database.password.get_secret_value() == "not-a-real-secret"
    assert settings.health.readiness_timeout_seconds == 1.5


def test_database_url_encodes_special_password_characters() -> None:
    database = DatabaseSettings(
        host="localhost",
        port=5432,
        name="discordia_servers",
        user="servers_service",
        password="characters:@/remain-valid",
    )

    assert database.url.drivername == "postgresql+asyncpg"
    assert database.url.password == "characters:@/remain-valid"
    assert database.url.database == "discordia_servers"


def test_database_password_is_required() -> None:
    with pytest.raises(ValidationError):
        DatabaseSettings(
            host="localhost",
            port=5432,
            name="discordia_servers",
            user="servers_service",
        )
