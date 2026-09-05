from collections.abc import Iterator

import pytest

from app.core.config import HealthSettings, MongoSettings, Settings


@pytest.fixture
def settings() -> Iterator[Settings]:
    yield Settings(
        _env_file=None,
        mongodb=MongoSettings(
            host="127.0.0.1",
            port=27017,
            name="discordia_communications_test",
            user="discordia_communications_test",
            password="test-only-password",
        ),
        health=HealthSettings(readiness_timeout_seconds=0.05),
    )
