import pytest

from app.core.config import DatabaseSettings, HealthSettings, Settings


@pytest.fixture
def settings() -> Settings:
    return Settings(
        _env_file=None,
        database=DatabaseSettings(
            host="127.0.0.1",
            port=5432,
            name="discordia_servers_test",
            user="discordia_servers_test",
            password="test-only-password",
        ),
        health=HealthSettings(readiness_timeout_seconds=0.05),
    )
