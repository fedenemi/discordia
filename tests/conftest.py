from collections.abc import Iterator

import pytest

from app.core.config import DatabaseSettings, HealthSettings, Settings


@pytest.fixture
def settings() -> Iterator[Settings]:
    yield Settings(
        _env_file=None,
        database=DatabaseSettings(
            host="127.0.0.1",
            port=5432,
            name="discordia_users_test",
            user="discordia_users_test",
            password="test-only-password",
        ),
        health=HealthSettings(readiness_timeout_seconds=0.05),
    )
