"""Add empty content-free daily counters and an immutable rollout boundary.

Existing messages, including surviving tombstones, are deliberately not backfilled:
previous community purges make the historical sent-message total unknowable.
"""

from datetime import UTC, datetime

from pymongo.asynchronous.database import AsyncDatabase

from app.db.migrations.versions.v0001_message_storage import (
    _assert_collection_definition,
    _collection_options,
)

VERSION = "0005_global_message_metrics"
DESCRIPTION = "track global message sends transactionally from rollout"
COLLECTION_VALIDATORS = {
    "usage_metric_days": {
        "$jsonSchema": {
            "bsonType": "object",
            "additionalProperties": False,
            "required": ["_id", "messages_sent"],
            "properties": {
                "_id": {"bsonType": "date"},
                "messages_sent": {"bsonType": "long", "minimum": 0},
            },
        }
    },
    "usage_metrics_state": {
        "$jsonSchema": {
            "bsonType": "object",
            "additionalProperties": False,
            "required": ["_id", "started_at"],
            "properties": {"_id": {"enum": ["platform"]}, "started_at": {"bsonType": "date"}},
        }
    },
}


async def upgrade(database: AsyncDatabase) -> None:
    """Create or verify strict schemas; retries retain the original cutover time.

    Both collections use MongoDB's unique _id index. Daily keys are UTC midnight,
    allowing bounded date scans without an additional index or identifying tags.
    Infra reconciles the runtime role separately: find/insert/update on daily
    counters and find-only on coverage. Migration credentials create both collections;
    no runtime account receives schema or aggregate-removal privileges.
    """
    for name, validator in COLLECTION_VALIDATORS.items():
        options = await _collection_options(database, name)
        if options is None:
            await database.create_collection(
                name, validator=validator, validationLevel="strict", validationAction="error"
            )
        else:
            _assert_collection_definition(name, options, validator)
    await database.usage_metrics_state.update_one(
        {"_id": "platform"}, {"$setOnInsert": {"started_at": datetime.now(UTC)}}, upsert=True
    )
