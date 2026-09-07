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
            replica_set="discordia_communications_test_rs",
            direct_connection=True,
            server_selection_timeout_seconds=0.1,
            connect_timeout_seconds=0.1,
            socket_timeout_seconds=0.1,
            max_pool_size=5,
            wait_queue_timeout_seconds=0.1,
        ),
        health=HealthSettings(readiness_timeout_seconds=0.05),
    )
