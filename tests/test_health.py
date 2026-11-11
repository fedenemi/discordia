import asyncio
from datetime import UTC, datetime
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pymongo.errors import OperationFailure

from app.core import factory, health
from app.core.config import Settings
from app.db.migrations.constants import (
    EXPECTED_SCHEMA_VERSIONS,
    REQUIRED_COLLECTIONS,
    SCHEMA_MIGRATIONS_COLLECTION,
)
from app.db.migrations.versions.v0004_message_search import SEARCH_INDEXES
from app.db.migrations.versions.v0006_server_metrics import INDEXES as SERVER_METRIC_INDEXES
from app.db.migrations.versions.v0008_message_reactions import REACTION_INDEXES
from app.db.migrations.versions.v0009_direct_messages import INDEXES as DIRECT_INDEXES
from app.db.migrations.versions.v0010_private_calls import INDEXES as CALL_INDEXES
from app.db.migrations.versions.v0012_activity_presence import INDEXES as PRESENCE_INDEXES
from app.db.migrations.versions.v0013_notification_history import INDEX as ACTIVITY_INDEX
from app.db.migrations.versions.v0014_message_attachments import INDEXES as ATTACHMENT_INDEXES


@pytest.mark.parametrize("failure", ["missing", "not_unique", "wrong_filter", "no_ttl", "hidden"])
async def test_call_readiness_requires_exact_reservation_and_retention_indexes(failure):
    database = StubDatabase(set(REQUIRED_COLLECTIONS), list(EXPECTED_SCHEMA_VERSIONS))
    reservation = database.call_indexes["uq_private_call_participant"]
    if failure == "missing":
        database.call_indexes.pop("uq_private_call_attempt")
    elif failure == "not_unique":
        reservation["unique"] = False
    elif failure == "wrong_filter":
        reservation["partialFilterExpression"] = {"state": "ringing"}
    elif failure == "no_ttl":
        database.call_indexes["ttl_private_call_cleanup"].pop("expireAfterSeconds")
    else:
        reservation["hidden"] = True
    assert await health._call_index_readiness_problem(database) == "private_calls_schema"


@pytest.mark.parametrize(
    "failure", ["missing_pair", "nonunique_attempt", "wrong_sequence", "partial_page"]
)
async def test_private_readiness_rejects_incompatible_indexes(failure):
    database = StubDatabase(set(REQUIRED_COLLECTIONS), list(EXPECTED_SCHEMA_VERSIONS))
    if failure == "missing_pair":
        database.search_indexes.pop("uq_direct_pair")
    elif failure == "nonunique_attempt":
        database.search_indexes["uq_direct_attempt"]["unique"] = False
    elif failure == "wrong_sequence":
        database.search_indexes["uq_direct_sequence"]["key"] = [("conversation_id", 1)]
    else:
        database.search_indexes["ix_direct_participant_page"]["partialFilterExpression"] = {
            "active": True
        }
    assert await health._direct_index_readiness_problem(database) == "direct_schema"


class StubAdmin:
    def __init__(
        self,
        hello: dict[str, Any],
        *,
        error: Exception | None = None,
        delay: float = 0,
    ) -> None:
        self.hello = hello
        self.error = error
        self.delay = delay
        self.calls = 0

    async def command(self, command: dict[str, int]) -> dict[str, Any]:
        self.calls += 1
        assert command == {"hello": 1}
        await asyncio.sleep(self.delay)
        if self.error is not None:
            raise self.error
        return self.hello


class StubMigrationCursor:
    def __init__(self, migrations: list[dict[str, str]], error: Exception | None = None) -> None:
        self.migrations = migrations
        self.error = error
        self.limit_value: int | None = None

    def limit(self, value: int) -> "StubMigrationCursor":
        self.limit_value = value
        return self

    def sort(self, key: str, direction: int) -> "StubMigrationCursor":
        assert key == "version" and direction == 1
        self.migrations.sort(key=lambda document: document["version"])
        return self

    async def to_list(self, *, length: int) -> list[dict[str, str]]:
        assert self.limit_value == len(EXPECTED_SCHEMA_VERSIONS) + 1
        assert length == len(EXPECTED_SCHEMA_VERSIONS) + 1
        if self.error is not None:
            raise self.error
        return self.migrations[:length]


class StubMigrationCollection:
    def __init__(self, migrations: list[dict[str, str]], error: Exception | None = None) -> None:
        self.migrations = migrations
        self.error = error
        self.calls = 0

    def find(
        self,
        filter_document: dict[str, object],
        projection: dict[str, int],
    ) -> StubMigrationCursor:
        self.calls += 1
        assert filter_document == {}
        assert projection == {"version": 1, "_id": 0}
        return StubMigrationCursor(self.migrations, self.error)


class StubDatabase:
    def __init__(
        self,
        collection_names: set[str],
        migration_versions: list[str],
        *,
        collection_error: Exception | None = None,
        migration_error: Exception | None = None,
    ) -> None:
        self.collection_names = collection_names
        self.collection_error = collection_error
        self.migrations = StubMigrationCollection(
            [{"version": version} for version in migration_versions], migration_error
        )
        self.metrics_state = {"_id": "platform", "started_at": datetime.now(UTC)}
        self.list_calls = 0
        self.search_indexes = {name: {"key": keys} for name, keys in SEARCH_INDEXES.items()}
        self.search_indexes.update(
            {
                index["name"]: {"key": index["keys"], "unique": True}
                for indexes in SERVER_METRIC_INDEXES.values()
                for index in indexes
            }
        )

        self.search_indexes.update(
            {
                index["name"]: {"key": index["keys"], "unique": index["unique"]}
                for index in REACTION_INDEXES
            }
        )
        self.message_reactions = self
        self.search_indexes.update(
            {
                index["name"]: {"key": index["keys"], "unique": index["unique"]}
                for indexes in DIRECT_INDEXES.values()
                for index in indexes
            }
        )
        self.search_indexes[ACTIVITY_INDEX["name"]] = {
            "key": ACTIVITY_INDEX["keys"],
            "unique": ACTIVITY_INDEX["unique"],
        }
        self.call_indexes = {
            index["name"]: {
                "key": index["keys"],
                **{key: value for key, value in index.items() if key not in {"keys", "name"}},
            }
            for index in CALL_INDEXES
        }

    async def index_information(self):
        return self.call_indexes

    async def list_collection_names(self) -> list[str]:
        self.list_calls += 1
        if self.collection_error is not None:
            raise self.collection_error
        return sorted(self.collection_names)

    def __getitem__(self, name: str) -> StubMigrationCollection:
        if name == "message_attachments":
            return StubAttachmentIndexes()
        if name == "presence_connections":
            return StubPresenceIndexes()
        if name in {
            "usage_metrics_state",
            "server_metrics_state",
            "server_metric_days",
            "server_activity_days",
            "direct_conversations",
            "direct_messages",
            "private_calls",
        }:
            return self
        if name == "messages":
            return self
        assert name == SCHEMA_MIGRATIONS_COLLECTION
        return self.migrations

    async def find_one(self, query):
        assert query in ({"_id": "platform"}, {"_id": "server"})
        return self.metrics_state

    def find(self, *_args):
        return StubSearchCursor(self.search_indexes)


class StubAttachmentIndexes:
    async def index_information(self):
        return {
            index["name"]: {"key": index["keys"], "unique": index.get("unique", False)}
            for index in ATTACHMENT_INDEXES
        }


class StubPresenceIndexes:
    async def index_information(self):
        return {
            index["name"]: {
                "key": index["keys"],
                **{key: value for key, value in index.items() if key not in {"keys", "name"}},
            }
            for index in PRESENCE_INDEXES
        }


@pytest.mark.parametrize("failure", ["missing", "wrong_keys", "no_ttl", "hidden"])
async def test_presence_readiness_requires_query_and_ttl_indexes(failure):
    indexes = await StubPresenceIndexes().index_information()
    if failure == "missing":
        indexes.pop("ix_presence_user_expiry")
    elif failure == "wrong_keys":
        indexes["ix_presence_user_expiry"]["key"] = [("user_id", 1)]
    elif failure == "no_ttl":
        indexes["ttl_presence_expiry"].pop("expireAfterSeconds")
    else:
        indexes["ttl_presence_expiry"]["hidden"] = True

    class Collection:
        async def index_information(self):
            return indexes

    assert (
        await health._presence_index_readiness_problem({"presence_connections": Collection()})
        == "presence_schema"
    )


class StubSearchCursor:
    def __init__(self, indexes):
        self.indexes = indexes

    def hint(self, name):
        self.name = name
        return self

    def limit(self, value):
        assert value == 1
        return self

    async def explain(self):
        index = self.indexes.get(self.name, {})
        return {
            "queryPlanner": {
                "winningPlan": {
                    "indexName": self.name,
                    "keyPattern": dict(index.get("key", [])),
                    "isUnique": index.get("unique", False),
                    "isPartial": "partialFilterExpression" in index,
                }
            }
        }


class StubProbeClient:
    def __init__(
        self,
        settings: Settings,
        *,
        hello: dict[str, Any] | None = None,
        collection_names: set[str] | None = None,
        migration_versions: list[str] | None = None,
        error: Exception | None = None,
        collection_error: Exception | None = None,
        migration_error: Exception | None = None,
        delay: float = 0,
    ) -> None:
        self.admin = StubAdmin(
            hello
            or {
                "isWritablePrimary": True,
                "setName": settings.mongodb.replica_set,
            },
            error=error,
            delay=delay,
        )
        self.database = StubDatabase(
            collection_names if collection_names is not None else set(REQUIRED_COLLECTIONS),
            (
                migration_versions
                if migration_versions is not None
                else list(EXPECTED_SCHEMA_VERSIONS)
            ),
            collection_error=collection_error,
            migration_error=migration_error,
        )
        self.closed = False

    def __getitem__(self, name: str) -> StubDatabase:
        return self.database

    async def close(self) -> None:
        self.closed = True


def install_probe(
    monkeypatch: pytest.MonkeyPatch,
    probe: StubProbeClient,
) -> list[float | None]:
    timeout_caps: list[float | None] = []

    def create_client(_settings: object, *, timeout_cap_seconds: float | None = None):
        timeout_caps.append(timeout_cap_seconds)
        return probe

    monkeypatch.setattr(health, "create_mongo_client", create_client)
    return timeout_caps


def test_livez_returns_ok_without_touching_mongodb(
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def unexpected_client(*_args: object, **_kwargs: object) -> None:
        raise AssertionError("liveness must not create a readiness client")

    monkeypatch.setattr(health, "create_mongo_client", unexpected_client)
    application = factory.create_app(settings)

    with TestClient(application) as client:
        response = client.get("/livez")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_readyz_checks_primary_collections_and_schema(
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    probe = StubProbeClient(settings)
    timeout_caps = install_probe(monkeypatch, probe)
    application = factory.create_app(settings)

    with TestClient(application) as client:
        response = client.get("/readyz")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}
    assert timeout_caps == [settings.health.readiness_timeout_seconds]
    assert probe.closed is True
    assert probe.database.list_calls == 1
    assert probe.database.migrations.calls == 1


def test_readyz_allows_additional_collections(
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    probe = StubProbeClient(settings, collection_names=set(REQUIRED_COLLECTIONS) | {"other"})
    install_probe(monkeypatch, probe)
    application = factory.create_app(settings)

    with TestClient(application) as client:
        response = client.get("/readyz")

    assert response.status_code == 200
    assert probe.closed is True


@pytest.mark.parametrize(
    ("hello", "collection_names", "migration_versions"),
    [
        ({"isWritablePrimary": False, "setName": "discordia_communications_test_rs"}, None, None),
        ({"isWritablePrimary": True}, None, None),
        ({"isWritablePrimary": True, "setName": "different-rs"}, None, None),
        (None, {"channel_streams", "messages"}, None),
        (None, None, []),
        (None, None, ["0001_message_storage"]),
        (None, None, [*EXPECTED_SCHEMA_VERSIONS, "0003_future"]),
    ],
)
def test_readyz_rejects_wrong_topology_or_schema(
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
    hello: dict[str, Any] | None,
    collection_names: set[str] | None,
    migration_versions: list[str] | None,
) -> None:
    probe = StubProbeClient(
        settings,
        hello=hello,
        collection_names=collection_names,
        migration_versions=migration_versions,
    )
    install_probe(monkeypatch, probe)
    application = factory.create_app(settings)

    with TestClient(application) as client:
        response = client.get("/readyz")

    assert response.status_code == 503
    assert response.json() == {"status": "unavailable"}
    assert probe.closed is True


def test_readyz_returns_503_when_mongodb_fails(
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    probe = StubProbeClient(settings, error=OSError("private provider detail"))
    install_probe(monkeypatch, probe)
    application = factory.create_app(settings)

    with caplog.at_level("WARNING", logger="app.core.health"), TestClient(application) as client:
        response = client.get("/readyz")
        repeated_response = client.get("/readyz")

    assert response.status_code == 503
    assert repeated_response.status_code == 503
    assert probe.closed is True
    warnings = [record.message for record in caplog.records if record.name == "app.core.health"]
    assert warnings == ["Readiness unavailable: mongodb=OSError, rabbitmq=ready"]
    assert "private provider detail" not in caplog.text


@pytest.mark.parametrize("stage", ["hello", "list_collections", "migration_history"])
def test_readyz_logs_mongodb_command_stage_without_provider_detail(
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    stage: str,
) -> None:
    error = OperationFailure("private provider detail", code=8000)
    probe = StubProbeClient(
        settings,
        error=error if stage == "hello" else None,
        collection_error=error if stage == "list_collections" else None,
        migration_error=error if stage == "migration_history" else None,
    )
    install_probe(monkeypatch, probe)
    application = factory.create_app(settings)

    with caplog.at_level("WARNING", logger="app.core.health"), TestClient(application) as client:
        response = client.get("/readyz")

    assert response.status_code == 503
    assert (
        f"Readiness unavailable: mongodb={stage}_OperationFailure_8000, rabbitmq=ready"
        in caplog.text
    )
    assert "private provider detail" not in caplog.text


def test_readyz_times_out_and_closes_probe_client(
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    probe = StubProbeClient(settings, delay=0.2)
    install_probe(monkeypatch, probe)
    application = factory.create_app(settings)

    with TestClient(application) as client:
        response = client.get("/readyz")

    assert response.status_code == 503
    assert response.json() == {"status": "unavailable"}
    assert probe.closed is True


@pytest.mark.parametrize("bound_and_consuming", [False, True])
def test_readyz_requires_unread_consumer_binding_but_no_source_checkpoint(
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
    bound_and_consuming: bool,
) -> None:
    """T4 / AC4: readiness tracks the consumer even when publication is disabled."""
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    probe = StubProbeClient(settings)
    install_probe(monkeypatch, probe)
    application = factory.create_app(settings)
    application.state.settings = settings
    for name in ("fanout_adapter", "revocation_consumer", "event_consumer"):
        setattr(
            application.state,
            name,
            SimpleNamespace(is_ready=AsyncMock(return_value=True)),
        )
    application.state.unread_consumer = SimpleNamespace(
        is_ready=AsyncMock(return_value=bound_and_consuming),
    )
    # No lifespan: this is an isolated health-route test, with no broker opened.
    client = TestClient(application)
    try:
        response = client.get("/readyz")
    finally:
        client.close()
    assert response.status_code == (200 if bound_and_consuming else 503)
    assert response.json() == {"status": "ok" if bound_and_consuming else "unavailable"}
    application.state.unread_consumer.is_ready.assert_awaited_once()
    assert probe.closed


@pytest.mark.parametrize("change", ["missing", "wrong_order", "partial", "unique"])
async def test_search_readiness_rejects_missing_or_incompatible_indexes(change):
    database = StubDatabase(set(REQUIRED_COLLECTIONS), list(EXPECTED_SCHEMA_VERSIONS))
    name = "ix_messages_server_created"
    if change == "missing":
        del database.search_indexes[name]
    elif change == "wrong_order":
        database.search_indexes[name]["key"] = [("server_id", 1), ("created_at", 1)]
    elif change == "partial":
        database.search_indexes[name]["partialFilterExpression"] = {"author_id": "private"}
    else:
        database.search_indexes[name]["unique"] = True
    assert await health._schema_readiness_problem(database) == "schema"


async def test_readiness_requires_persisted_metrics_coverage():
    database = StubDatabase(set(REQUIRED_COLLECTIONS), list(EXPECTED_SCHEMA_VERSIONS))
    database.metrics_state = None
    assert await health._schema_readiness_problem(database) == "metrics_coverage"


@pytest.mark.parametrize("change", ["missing", "key", "unique", "partial"])
async def test_server_metric_readiness_rejects_incompatible_unique_indexes(change):
    database = StubDatabase(REQUIRED_COLLECTIONS, list(EXPECTED_SCHEMA_VERSIONS))
    name = "uq_server_activity_day"
    if change == "missing":
        del database.search_indexes[name]
    elif change == "key":
        database.search_indexes[name]["key"] = [("server_id", 1), ("user_id", 1)]
    elif change == "unique":
        database.search_indexes[name]["unique"] = False
    else:
        database.search_indexes[name]["partialFilterExpression"] = {"user_id": None}
    assert await health._schema_readiness_problem(database) == "server_metrics_schema"
