from typing import Any

import pytest

from app.db.migrations import Migration, discover_migrations, run_migrations
from app.db.migrations.constants import EXPECTED_SCHEMA_VERSION


class FakeCursor:
    def __init__(self, documents: list[dict[str, Any]]) -> None:
        self.documents = documents

    def sort(self, *_args: object) -> "FakeCursor":
        self.documents.sort(key=lambda document: document["version"])
        return self

    async def to_list(self, length: int | None = None) -> list[dict[str, Any]]:
        return self.documents[:length]


class FakeMigrationLog:
    def __init__(self) -> None:
        self.documents: dict[str, dict[str, Any]] = {}
        self.indexes: dict[str, dict[str, Any]] = {}

    async def index_information(self) -> dict[str, dict[str, Any]]:
        return self.indexes

    async def create_index(self, keys: list[tuple[str, int]], **kwargs: object) -> None:
        self.indexes[str(kwargs["name"])] = {
            "key": keys,
            "unique": kwargs.get("unique", False),
        }

    def find(self, *_args: object) -> FakeCursor:
        return FakeCursor([{"version": version} for version in self.documents])

    async def insert_one(self, document: dict[str, Any]) -> None:
        self.documents[document["version"]] = document


class FakeDatabase:
    def __init__(self) -> None:
        self.migration_log = FakeMigrationLog()

    def __getitem__(self, collection: str) -> FakeMigrationLog:
        assert collection == "_schema_migrations"
        return self.migration_log


async def test_migration_runner_applies_each_version_once() -> None:
    database = FakeDatabase()
    calls = 0

    async def upgrade(_: object) -> None:
        nonlocal calls
        calls += 1

    migration = Migration(version="0001", description="test migration", upgrade=upgrade)

    assert await run_migrations(database, [migration]) == ["0001"]
    assert await run_migrations(database, [migration]) == []
    assert database.migration_log.indexes["uq_schema_migrations_version"]["unique"] is True
    assert calls == 1


@pytest.mark.parametrize("history", [["unknown"], ["0002"]])
async def test_migration_runner_rejects_unknown_or_out_of_order_history(
    history: list[str],
) -> None:
    database = FakeDatabase()
    database.migration_log.documents = {version: {"version": version} for version in history}

    async def upgrade(_: object) -> None:
        raise AssertionError("incompatible history must fail before migration")

    migration = Migration(version="0001", description="test migration", upgrade=upgrade)

    with pytest.raises(RuntimeError, match="unknown or out of order"):
        await run_migrations(database, [migration])


async def test_migration_runner_rejects_incompatible_history_index() -> None:
    database = FakeDatabase()
    database.migration_log.indexes["uq_schema_migrations_version"] = {
        "key": [("version", 1)],
        "unique": False,
    }

    with pytest.raises(RuntimeError, match="history index"):
        await run_migrations(database, [])


def test_initial_migration_is_discovered_at_expected_version() -> None:
    migrations = discover_migrations()

    assert [migration.version for migration in migrations] == [EXPECTED_SCHEMA_VERSION]
