import logging
import os
import subprocess
import sys
import threading
from collections.abc import AsyncIterator, Callable, Iterator
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest
import pytest_asyncio
from opentelemetry.proto.collector.trace.v1.trace_service_pb2 import ExportTraceServiceRequest
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from app.core import log_config
from app.core.config import (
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


class OtlpSink:
    """Receive OTLP/HTTP trace exports on a loopback port and decode their spans."""

    def __init__(self) -> None:
        sink = self
        self.paths: list[str] = []
        self.requests: list[ExportTraceServiceRequest] = []

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self) -> None:
                body = self.rfile.read(int(self.headers["Content-Length"]))
                sink.paths.append(self.path)
                sink.requests.append(ExportTraceServiceRequest.FromString(body))
                self.send_response(200)
                self.send_header("Content-Length", "0")
                self.end_headers()

            def log_message(self, *arguments: object) -> None:
                """Keep the stub silent; assertions read the decoded requests."""

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.endpoint = f"http://127.0.0.1:{self._server.server_port}"
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()

    def spans(self) -> list:
        """Return every exported span, flattened across resources and scopes."""
        return [
            span
            for request in self.requests
            for resource in request.resource_spans
            for scope in resource.scope_spans
            for span in scope.spans
        ]

    def service_names(self) -> set[str]:
        return {
            attribute.value.string_value
            for request in self.requests
            for resource in request.resource_spans
            for attribute in resource.resource.attributes
            if attribute.key == "service.name"
        }

    def close(self) -> None:
        self._server.shutdown()
        self._server.server_close()
        self._thread.join(timeout=5)


@pytest.fixture
def otlp_sink(monkeypatch: pytest.MonkeyPatch) -> Iterator[OtlpSink]:
    """Enable tracing against a local collector stub for the duration of one test."""
    sink = OtlpSink()
    monkeypatch.setenv("OTEL_EXPORTER_OTLP_ENDPOINT", sink.endpoint)
    try:
        yield sink
    finally:
        sink.close()


@pytest.fixture
def restore_logging() -> Iterator[None]:
    """Undo process-wide logging configuration changed by a test."""
    loggers = [logging.getLogger(name) for name in ("", "app", *log_config._UVICORN_LOGGERS)]
    saved = [(item, item.level, item.propagate, list(item.handlers)) for item in loggers]
    try:
        yield
    finally:
        for item, level, propagate, handlers in saved:
            item.setLevel(level)
            item.propagate = propagate
            item.handlers[:] = handlers


@pytest.fixture
def action_lines(caplog: pytest.LogCaptureFixture) -> Callable[[], list[dict[str, object]]]:
    """Read the committed-action lines of a test as their message plus members."""
    caplog.set_level(logging.INFO, logger="app.actions")

    def read() -> list[dict[str, object]]:
        return [
            {"message": record.getMessage()}
            | {
                name: value
                for name, value in record.__dict__.items()
                if name not in log_config._RECORD_ATTRIBUTES
            }
            for record in caplog.records
            if record.name == "app.actions"
        ]

    return read


@pytest.fixture
def settings() -> Iterator[Settings]:
    yield Settings(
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


@pytest.fixture(scope="session")
def integration_database() -> Iterator[IntegrationDatabase]:
    if os.getenv("RUN_POSTGRES_INTEGRATION_TESTS") != "1":
        pytest.skip("set RUN_POSTGRES_INTEGRATION_TESTS=1 to use the isolated test database")

    env_file = Path(os.getenv("TEST_DATABASE_ENV_FILE", "../discordia-infra/.env.test"))
    runtime = Settings(_env_file=env_file, _env_prefix="SERVERS_")
    migration = DatabaseMigrationSettings(_env_file=env_file, _env_prefix="SERVERS_")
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
async def database_connection(runtime_engine: AsyncEngine) -> AsyncIterator[AsyncConnection]:
    async with runtime_engine.connect() as connection:
        transaction = await connection.begin()
        try:
            yield connection
        finally:
            if transaction.is_active:
                await transaction.rollback()
