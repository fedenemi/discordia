import pytest
from pydantic import ValidationError

from app.core.config import Settings


def test_settings_reads_database_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DATABASE_HOST", "users-db")
    monkeypatch.setenv("DATABASE_PORT", "5432")
    monkeypatch.setenv("DATABASE_NAME", "discordia_users")
    monkeypatch.setenv("DATABASE_USER", "users_service")
    monkeypatch.setenv("DATABASE_PASSWORD", "not-a-real-secret")

    settings = Settings(_env_file=None)

    assert settings.database_host == "users-db"
    assert settings.database_port == 5432
    assert settings.database_name == "discordia_users"
    assert settings.database_user == "users_service"
    assert settings.database_password.get_secret_value() == "not-a-real-secret"


def test_database_url_encodes_special_password_characters() -> None:
    settings = Settings(
        _env_file=None,
        database_host="localhost",
        database_port=5432,
        database_name="discordia_users",
        database_user="users_service",
        database_password="characters:@/remain-valid",
    )

    assert settings.database_url.drivername == "postgresql+asyncpg"
    assert settings.database_url.password == "characters:@/remain-valid"
    assert settings.database_url.database == "discordia_users"


def test_database_password_is_required(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("DATABASE_PASSWORD", raising=False)

    with pytest.raises(ValidationError):
        Settings(
            _env_file=None,
            database_host="localhost",
            database_port=5432,
            database_name="discordia_users",
            database_user="users_service",
        )
