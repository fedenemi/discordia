import os
import subprocess
import sys
from collections.abc import AsyncIterator, Iterator
from dataclasses import dataclass
from pathlib import Path

import pytest
import pytest_asyncio
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from sqlalchemy import pool
from sqlalchemy.ext.asyncio import (
    AsyncConnection,
    AsyncEngine,
    create_async_engine,
)

from app.core.config import (
    AuthenticationSettings,
    CloudinarySettings,
    DatabaseMigrationSettings,
    DatabaseSettings,
    HealthSettings,
    Settings,
)
from app.db.session import create_database_engine


@dataclass(frozen=True)
class IntegrationDatabase:
    """Hold validated runtime and migration settings for the isolated database."""

    runtime: Settings
    migration: DatabaseMigrationSettings

    def migration_environment(self) -> dict[str, str]:
        """Build Alembic's unprefixed environment without runtime credentials."""
        environment = os.environ.copy()
        environment.pop("DATABASE_USER", None)
        environment.pop("DATABASE_PASSWORD", None)
        environment.update(
            {
                "DATABASE_HOST": self.migration.database_host,
                "DATABASE_PORT": str(self.migration.database_port),
                "DATABASE_NAME": self.migration.database_name,
                "DATABASE_MIGRATION_USER": self.migration.database_migration_user,
                "DATABASE_MIGRATION_PASSWORD": (
                    self.migration.database_migration_password.get_secret_value()
                ),
                "DATABASE_RUNTIME_ROLE": self.migration.database_runtime_role,
            }
        )
        return environment


@pytest.fixture(scope="session")
def rsa_private_key_path(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """Create disposable RSA key material outside the repository."""
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    key_path = tmp_path_factory.mktemp("auth-keys") / "private.pem"
    key_path.write_bytes(
        private_key.private_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PrivateFormat.PKCS8,
            encryption_algorithm=serialization.NoEncryption(),
        )
    )
    return key_path


@pytest.fixture
def settings(rsa_private_key_path: Path) -> Iterator[Settings]:
    yield Settings(
        _env_file=None,
        database=DatabaseSettings(
            host="127.0.0.1",
            port=5432,
            name="discordia_users_test",
            user="discordia_users_test",
            password="test-only-password",
        ),
        auth=AuthenticationSettings(
            private_key_path=rsa_private_key_path,
            key_id="test-key-1",
            refresh_cookie_secure=False,
        ),
        health=HealthSettings(readiness_timeout_seconds=0.05),
        cloudinary=CloudinarySettings(
            cloud_name="test-cloud",
            api_key="test-key",
            api_secret="test-secret",
        ),
    )


@pytest.fixture(scope="session")
def integration_database() -> Iterator[IntegrationDatabase]:
    if os.getenv("RUN_POSTGRES_INTEGRATION_TESTS") != "1":
        pytest.skip("set RUN_POSTGRES_INTEGRATION_TESTS=1 to use the isolated test database")

    env_file = Path(os.getenv("TEST_DATABASE_ENV_FILE", "../discordia-infra/.env.test"))
    runtime = Settings(_env_file=env_file, _env_prefix="USERS_")
    migration = DatabaseMigrationSettings(_env_file=env_file, _env_prefix="USERS_")
    database = IntegrationDatabase(runtime=runtime, migration=migration)

    if not runtime.database.name.endswith("_test"):
        pytest.fail("integration tests require a database whose name ends in _test")
    if migration.database_name != runtime.database.name:
        pytest.fail("runtime and migration settings must target the same isolated database")
    if (
        migration.database_host != runtime.database.host
        or migration.database_port != runtime.database.port
    ):
        pytest.fail("runtime and migration settings must target the same isolated address")
    if migration.database_runtime_role != runtime.database.user:
        pytest.fail("DATABASE_RUNTIME_ROLE must identify the configured runtime user")

    migration_commands = [("upgrade", "head")]
    if os.getenv("SKIP_POSTGRES_SCHEMA_RESET") != "1":
        migration_commands.insert(0, ("downgrade", "base"))

    for arguments in migration_commands:
        completed = subprocess.run(
            [sys.executable, "-m", "alembic", *arguments],
            cwd=Path(__file__).parents[1],
            env=database.migration_environment(),
            capture_output=True,
            text=True,
            check=False,
            timeout=60,
        )
        if completed.returncode != 0:
            pytest.fail(f"isolated Alembic {' '.join(arguments)} failed")

    yield database


@pytest_asyncio.fixture
async def runtime_engine(
    integration_database: IntegrationDatabase,
) -> AsyncIterator[AsyncEngine]:
    engine = create_database_engine(integration_database.runtime)
    try:
        yield engine
    finally:
        await engine.dispose()


@pytest_asyncio.fixture
async def migration_engine(
    integration_database: IntegrationDatabase,
) -> AsyncIterator[AsyncEngine]:
    migration = integration_database.migration
    engine = create_async_engine(
        migration.url,
        poolclass=pool.NullPool,
        connect_args={
            "timeout": migration.database_migration_connect_timeout_seconds,
            "server_settings": {
                "statement_timeout": str(
                    int(migration.database_migration_statement_timeout_seconds * 1000)
                ),
                "lock_timeout": str(int(migration.database_migration_lock_timeout_seconds * 1000)),
            },
        },
        hide_parameters=True,
    )
    try:
        yield engine
    finally:
        await engine.dispose()


@pytest_asyncio.fixture
async def database_connection(runtime_engine: AsyncEngine) -> AsyncIterator[AsyncConnection]:
    async with runtime_engine.connect() as connection:
        transaction = await connection.begin()
        try:
            yield connection
        finally:
            if transaction.is_active:
                await transaction.rollback()
