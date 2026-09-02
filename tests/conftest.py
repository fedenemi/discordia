from collections.abc import Iterator

import pytest

from app.core.config import Settings


@pytest.fixture
def settings() -> Iterator[Settings]:
    yield Settings(
        _env_file=None,
        database_host="127.0.0.1",
        database_port=5432,
        database_name="discordia_users_test",
        database_user="discordia_users_test",
        database_password="test-only-password",
    )
