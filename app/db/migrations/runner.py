"""Discover and apply versioned MongoDB schema and data migrations.

Migration operations must be idempotent and this runner must have a single
active executor. Applied versions are recorded in the service database, but the
runner does not provide a distributed lock or cross-document transactions.
"""

from collections.abc import Awaitable, Callable, Iterable
from dataclasses import dataclass
from datetime import UTC, datetime
from importlib import import_module
from pkgutil import iter_modules
from types import ModuleType
from typing import Any

from pymongo import ASCENDING

from app.db.migrations import versions
from app.db.migrations.constants import SCHEMA_MIGRATIONS_COLLECTION

MigrationOperation = Callable[[Any], Awaitable[None]]


@dataclass(frozen=True)
class Migration:
    """Describe one immutable, versioned MongoDB migration operation."""

    version: str
    description: str
    upgrade: MigrationOperation


def _migration_from_module(module: ModuleType) -> Migration:
    """Validate a migration module and convert it to an executable definition."""
    try:
        version = module.VERSION
        description = module.DESCRIPTION
        upgrade = module.upgrade
    except AttributeError as error:
        raise ValueError(f"invalid migration module: {module.__name__}") from error

    if not isinstance(version, str) or not isinstance(description, str) or not callable(upgrade):
        raise ValueError(f"invalid migration module: {module.__name__}")

    return Migration(version=version, description=description, upgrade=upgrade)


def discover_migrations() -> tuple[Migration, ...]:
    """Load uniquely versioned migration modules in deterministic filename order.

    Raises:
        ValueError: If a module has an invalid contract or a duplicate version.
    """
    modules = (
        import_module(f"{versions.__name__}.{module.name}")
        for module in sorted(iter_modules(versions.__path__), key=lambda item: item.name)
        if module.name.startswith("v")
    )
    migrations = tuple(_migration_from_module(module) for module in modules)

    migration_versions = [migration.version for migration in migrations]
    if len(migration_versions) != len(set(migration_versions)):
        raise ValueError("MongoDB migration versions must be unique")

    return migrations


async def run_migrations(
    database: Any,
    migrations: Iterable[Migration] | None = None,
) -> list[str]:
    """Apply pending migrations sequentially and record successful versions.

    Each migration must tolerate being retried after a partial failure. Callers
    must ensure that only one runner operates on a database at a time.

    Returns:
        The versions applied by this invocation, in execution order.
    """
    selected_migrations = tuple(migrations if migrations is not None else discover_migrations())
    known_versions = [migration.version for migration in selected_migrations]
    if len(known_versions) != len(set(known_versions)):
        raise ValueError("MongoDB migration versions must be unique")

    migration_log = database[SCHEMA_MIGRATIONS_COLLECTION]
    current_indexes = await migration_log.index_information()
    history_index = current_indexes.get("uq_schema_migrations_version")
    if history_index is None:
        await migration_log.create_index(
            [("version", ASCENDING)],
            name="uq_schema_migrations_version",
            unique=True,
        )
    else:
        raw_keys = history_index["key"]
        history_keys = list(raw_keys.items()) if hasattr(raw_keys, "items") else list(raw_keys)
    if history_index is not None and (
        history_keys != [("version", ASCENDING)]
        or not history_index.get("unique", False)
        or history_index.get("collation") is not None
        or history_index.get("partialFilterExpression") is not None
        or history_index.get("sparse", False)
        or history_index.get("hidden", False)
    ):
        raise RuntimeError("schema migration history index has an incompatible definition")

    history = (
        await migration_log.find({}, {"_id": 0, "version": 1})
        .sort("version", ASCENDING)
        .to_list(length=len(known_versions) + 1)
    )
    applied_versions = [document["version"] for document in history]
    if applied_versions != known_versions[: len(applied_versions)]:
        raise RuntimeError("schema migration history is unknown or out of order")

    applied: list[str] = []
    for migration in selected_migrations:
        if migration.version in applied_versions:
            continue

        await migration.upgrade(database)
        await migration_log.insert_one(
            {
                "version": migration.version,
                "description": migration.description,
                "applied_at": datetime.now(UTC),
            }
        )
        applied.append(migration.version)

    return applied
