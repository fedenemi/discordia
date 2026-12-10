import asyncio
from collections.abc import Sequence
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app.core import factory, health
from app.core.config import Settings


class StubConnection:
    def __init__(
        self,
        *,
        readiness: tuple[bool, bool] | None = (True, True),
        error: Exception | None = None,
        delay: float = 0,
    ) -> None:
        self.readiness = readiness
        self.error = error
        self.delay = delay
        self.terminated = False

    async def fetchrow(self, query: str, *arguments: object) -> Sequence[bool] | None:
        await asyncio.sleep(self.delay)
        if self.error is not None:
            raise self.error
        assert arguments == (health.EXPECTED_DATABASE_REVISION,)
        return self.readiness

    def terminate(self) -> None:
        self.terminated = True


class StubConnector:
    def __init__(
        self,
        connection: StubConnection,
        *,
        error: Exception | None = None,
    ) -> None:
        self.connection = connection
        self.error = error
        self.calls = 0
        self.last_kwargs: dict[str, object] = {}

    async def __call__(self, **kwargs: object) -> StubConnection:
        self.calls += 1
        self.last_kwargs = kwargs
        if self.error is not None:
            raise self.error
        return self.connection


def _set_connector(
    monkeypatch: pytest.MonkeyPatch,
    connection: StubConnection,
    *,
    error: Exception | None = None,
) -> StubConnector:
    connector = StubConnector(connection, error=error)
    # Keep the probe stub local: background publishers use asyncpg independently.
    monkeypatch.setattr(health, "asyncpg", SimpleNamespace(connect=connector))
    return connector


def test_livez_returns_ok_without_touching_database(
    monkeypatch: pytest.MonkeyPatch,
    settings: Settings,
) -> None:
    connector = _set_connector(
        monkeypatch,
        StubConnection(),
        error=AssertionError("must not run"),
    )
    application = factory.create_app(settings)

    with TestClient(application) as client:
        response = client.get("/livez")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}
    assert connector.calls == 0


def test_readyz_returns_ok_and_terminates_probe_connection(
    monkeypatch: pytest.MonkeyPatch,
    settings: Settings,
) -> None:
    connection = StubConnection()
    connector = _set_connector(monkeypatch, connection)
    application = factory.create_app(settings)

    with TestClient(application) as client:
        response = client.get("/readyz")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}
    assert connector.calls == 1
    assert connector.last_kwargs["timeout"] == settings.health.readiness_timeout_seconds
    assert connector.last_kwargs["command_timeout"] == settings.health.readiness_timeout_seconds
    assert connector.last_kwargs["server_settings"] == {"statement_timeout": "50"}
    assert connection.terminated is True


def test_readiness_requires_the_integrated_identity_revision_and_tables() -> None:
    assert health.EXPECTED_DATABASE_REVISION == "0012_password_login_lockout"
    assert (
        "column_name IN ('password_failed_attempts', 'password_locked_until')"
        in health.SCHEMA_READINESS_QUERY
    )
    assert "to_regclass('public.platform_incidents') IS NOT NULL" in health.SCHEMA_READINESS_QUERY
    assert (
        "to_regclass('public.ix_platform_incidents_active') IS NOT NULL"
        in health.SCHEMA_READINESS_QUERY
    )
    assert "to_regclass('public.user_blocks') IS NOT NULL" in health.SCHEMA_READINESS_QUERY
    assert "to_regclass('public.device_pin_credentials') IS NOT NULL" in (
        health.SCHEMA_READINESS_QUERY
    )
    assert "to_regclass('public.federated_identities') IS NOT NULL" in (
        health.SCHEMA_READINESS_QUERY
    )
    assert "to_regclass('public.two_factor_configurations') IS NOT NULL" in (
        health.SCHEMA_READINESS_QUERY
    )
    assert "to_regclass('public.two_factor_recovery_codes') IS NOT NULL" in (
        health.SCHEMA_READINESS_QUERY
    )
    assert "to_regclass('public.two_factor_challenges') IS NOT NULL" in (
        health.SCHEMA_READINESS_QUERY
    )


def test_readyz_returns_503_when_database_connect_fails(
    monkeypatch: pytest.MonkeyPatch,
    settings: Settings,
) -> None:
    connector = _set_connector(monkeypatch, StubConnection(), error=OSError())
    application = factory.create_app(settings)

    with TestClient(application) as client:
        response = client.get("/readyz")

    assert response.status_code == 503
    assert response.json() == {"status": "unavailable"}
    assert connector.calls == 1


@pytest.mark.parametrize("readiness", [(False, True), (True, False), None])
def test_readyz_returns_503_when_schema_is_not_ready(
    monkeypatch: pytest.MonkeyPatch,
    settings: Settings,
    readiness: tuple[bool, bool] | None,
) -> None:
    connection = StubConnection(readiness=readiness)
    _set_connector(monkeypatch, connection)
    application = factory.create_app(settings)

    with TestClient(application) as client:
        response = client.get("/readyz")

    assert response.status_code == 503
    assert response.json() == {"status": "unavailable"}
    assert connection.terminated is True


def test_readyz_timeout_terminates_the_unresponsive_connection(
    monkeypatch: pytest.MonkeyPatch,
    settings: Settings,
) -> None:
    connection = StubConnection(delay=0.2)
    _set_connector(monkeypatch, connection)
    application = factory.create_app(settings)

    with TestClient(application) as client:
        response = client.get("/readyz")

    assert response.status_code == 503
    assert response.json() == {"status": "unavailable"}
    assert connection.terminated is True
