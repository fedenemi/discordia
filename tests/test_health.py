import asyncio
from collections.abc import Sequence

import pytest
from fastapi.testclient import TestClient

from app.core import factory, health
from app.core.config import Settings


class StubConnection:
    def __init__(
        self,
        *,
        readiness: tuple[bool, ...] | None = (
            True,
            True,
            True,
            True,
            True,
            True,
            True,
            True,
            True,
            True,
        ),
        error: Exception | None = None,
        delay: float = 0,
    ) -> None:
        self.readiness = readiness
        self.error = error
        self.delay = delay
        self.terminated = False
        self.coverage = True
        self.coverage_calls = 0

    async def fetchrow(self, query: str, *arguments: object) -> Sequence[bool] | None:
        await asyncio.sleep(self.delay)
        if self.error is not None:
            raise self.error
        assert arguments == (health.EXPECTED_DATABASE_REVISION,)
        return self.readiness

    async def fetchval(self, query: str) -> bool:
        assert "server_metrics_state" in query
        self.coverage_calls += 1
        return self.coverage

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
    monkeypatch.setattr(health.asyncpg, "connect", connector)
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
    assert health.EXPECTED_DATABASE_REVISION == "0020_merge_investigation_indexes"
    assert "custom_emojis" in health.SCHEMA_READINESS_QUERY
    assert "manage_emojis" in health.SCHEMA_READINESS_QUERY
    assert "mention_everyone" in health.SCHEMA_READINESS_QUERY
    assert "server_deletions" in health.SCHEMA_READINESS_QUERY
    assert "moderation_audit_entries" in health.SCHEMA_READINESS_QUERY
    assert "ix_moderation_audit_entries_server_occurred_at_id" in health.SCHEMA_READINESS_QUERY
    assert "ix_moderation_reports_target_created_at_id" in health.SCHEMA_READINESS_QUERY
    assert "ix_moderation_audit_entries_target_occurred_at_id" in health.SCHEMA_READINESS_QUERY
    assert "uq_categories_server_id_name" in health.SCHEMA_READINESS_QUERY
    assert "ix_member_mutes_server_membership_expires_at" in health.SCHEMA_READINESS_QUERY
    assert "uq_categories_server_id_position" in health.SCHEMA_READINESS_QUERY
    assert "uq_channels_server_id_category_id_position" in health.SCHEMA_READINESS_QUERY
    assert "uq_moderation_reports_pending_user" in health.SCHEMA_READINESS_QUERY
    assert "ck_moderation_reports_reason_normalized" in health.SCHEMA_READINESS_QUERY
    assert "ck_moderation_reports_resolution_state" in health.SCHEMA_READINESS_QUERY
    assert connector.calls == 1
    assert connector.last_kwargs["timeout"] == settings.health.readiness_timeout_seconds
    assert connector.last_kwargs["command_timeout"] == settings.health.readiness_timeout_seconds
    assert connector.last_kwargs["server_settings"] == {"statement_timeout": "50"}
    assert connection.terminated is True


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


@pytest.mark.parametrize(
    ("readiness", "expected_status"),
    [
        pytest.param(
            (True, True, True, True, True, True, True, True, True, False),
            503,
            id="incompatible-role-permissions",
        ),
        pytest.param(
            (False, True, True, True, True, True, True, True, True, True), 503, id="old-revision"
        ),
        pytest.param(
            (True, False, True, True, True, True, True, True, True, True), 503, id="missing-schema"
        ),
        pytest.param(
            (True, True, False, True, True, True, True, True, True, True),
            503,
            id="missing-visibility-index",
        ),
        pytest.param(
            (True, True, True, False, True, True, True, True, True, True),
            503,
            id="missing-category-constraint",
        ),
        pytest.param(
            (True, True, True, True, False, True, True, True, True, True),
            503,
            id="missing-mute-index",
        ),
        pytest.param(
            (True, True, True, True, True, False, True, True, True, True),
            503,
            id="missing-ordering",
        ),
        pytest.param((True,) * 6 + (False, True, True, True), 503, id="settings-columns"),
        pytest.param((True,) * 7 + (False, True, True), 503, id="settings-version-check"),
        pytest.param((True,) * 8 + (False, True), 503, id="settings-event-vocabulary"),
        pytest.param(None, 503, id="missing-query-result"),
    ],
)
def test_readyz_rejects_an_old_revision_or_missing_schema_component(
    monkeypatch: pytest.MonkeyPatch,
    settings: Settings,
    readiness: tuple[bool, ...] | None,
    expected_status: int,
) -> None:
    connection = StubConnection(readiness=readiness)
    _set_connector(monkeypatch, connection)
    application = factory.create_app(settings)

    with TestClient(application) as client:
        response = client.get("/readyz")

    assert response.status_code == expected_status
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


def test_readyz_requires_stored_metric_coverage(monkeypatch, settings):
    connection = StubConnection()
    connection.coverage = False
    _set_connector(monkeypatch, connection)
    with TestClient(factory.create_app(settings)) as client:
        assert client.get("/readyz").status_code == 503
    assert connection.coverage_calls == 1
    assert connection.terminated
