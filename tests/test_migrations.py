from typing import Any

from app.db.migrations import Migration, run_migrations


class FakeMigrationLog:
    def __init__(self) -> None:
        self.documents: dict[str, dict[str, Any]] = {}
        self.index_created = False

    async def create_index(self, *args: object, **kwargs: object) -> None:
        self.index_created = True

    async def find_one(self, query: dict[str, str]) -> dict[str, Any] | None:
        return self.documents.get(query["version"])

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
    assert database.migration_log.index_created
    assert calls == 1
