import os
from pathlib import Path

import pytest

from app.core.config import Settings
from app.db.client import create_mongo_client


@pytest.mark.integration
async def test_real_mongodb_connection() -> None:
    if os.getenv("RUN_MONGODB_INTEGRATION_TESTS") != "1":
        pytest.skip("set RUN_MONGODB_INTEGRATION_TESTS=1 to use the isolated test database")

    env_file = Path(os.getenv("TEST_DATABASE_ENV_FILE", "../discordia-infra/.env.test"))
    if env_file.is_file():
        settings = Settings(_env_file=env_file, _env_prefix="COMMUNICATIONS_")
    else:
        settings = Settings(_env_file=None)

    if not settings.mongodb.name.endswith("_test"):
        pytest.fail("integration tests require a database whose name ends in _test")

    client = create_mongo_client(settings.mongodb)

    try:
        response = await client[settings.mongodb.name].command("ping")
        connection_status = await client[settings.mongodb.name].command(
            "connectionStatus",
            showPrivileges=True,
        )
    finally:
        await client.close()

    assert response["ok"] == 1
    roles = {role["role"] for role in connection_status["authInfo"]["authenticatedUserRoles"]}
    assert roles == {"readWrite"}
