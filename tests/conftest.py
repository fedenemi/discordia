import os
import subprocess
import sys
import threading
from collections.abc import AsyncIterator, Iterator
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest
import pytest_asyncio
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from opentelemetry.proto.collector.trace.v1.trace_service_pb2 import ExportTraceServiceRequest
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


@dataclass(frozen=True)
class ExportedSpan:
    """One span as a collector received it, reduced to what the tests assert on."""

    service_name: str
    name: str
    kind: int
    trace_id: str
    span_id: str
    attributes: dict[str, object]


class OtlpCollector:
    """Stand in for an OTLP/HTTP collector on a loopback port chosen by the system.

    It records every request it receives, so a test can prove both that spans were
    exported and that nothing was sent at all.
    """

    def __init__(self) -> None:
        self.requests: list[tuple[str, str, bytes]] = []
        collector = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self) -> None:
                body = self.rfile.read(int(self.headers.get("Content-Length", "0")))
                collector.requests.append((self.command, self.path, body))
                self.send_response(200)
                self.send_header("Content-Length", "0")
                self.end_headers()

            do_GET = do_POST

            def log_message(self, *_arguments: object) -> None:
                return None

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()

    @property
    def endpoint(self) -> str:
        return f"http://127.0.0.1:{self._server.server_port}"

    def spans(self) -> list[ExportedSpan]:
        """Decode every span exported so far to ``/v1/traces``."""
        exported = []
        for method, path, body in self.requests:
            if (method, path) != ("POST", "/v1/traces"):
                continue
            for resource_spans in ExportTraceServiceRequest.FromString(body).resource_spans:
                resource = _attributes(resource_spans.resource.attributes)
                for scope_spans in resource_spans.scope_spans:
                    exported.extend(
                        ExportedSpan(
                            service_name=str(resource.get("service.name")),
                            name=span.name,
                            kind=span.kind,
                            trace_id=span.trace_id.hex(),
                            span_id=span.span_id.hex(),
                            attributes=_attributes(span.attributes),
                        )
                        for span in scope_spans.spans
                    )
        return exported

    def close(self) -> None:
        self._server.shutdown()
        self._server.server_close()
        self._thread.join(timeout=5)


def _attributes(pairs) -> dict[str, object]:
    return {
        pair.key: getattr(pair.value, pair.value.WhichOneof("value") or "string_value")
        for pair in pairs
    }


@pytest.fixture
def otel_environment(monkeypatch: pytest.MonkeyPatch) -> pytest.MonkeyPatch:
    """Start every tracing test from an environment without any ``OTEL_*`` variable."""
    for name in [name for name in os.environ if name.startswith("OTEL_")]:
        monkeypatch.delenv(name)
    return monkeypatch


@pytest.fixture
def otlp_collector(otel_environment: pytest.MonkeyPatch) -> Iterator[OtlpCollector]:
    """Run a local collector and point the standard OTLP endpoint variable at it."""
    collector = OtlpCollector()
    otel_environment.setenv("OTEL_EXPORTER_OTLP_ENDPOINT", collector.endpoint)
    otel_environment.setenv("OTEL_EXPORTER_OTLP_TIMEOUT", "5")
    try:
        yield collector
    finally:
        collector.close()
