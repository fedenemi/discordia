"""Create server-scoped aggregates with independent immutable coverage."""

from datetime import UTC, datetime

from app.db.migrations.versions.v0001_message_storage import (
    _assert_collection_definition,
    _collection_options,
)

VERSION = "0006_server_metrics"
DESCRIPTION = "retain server activity and message counts from rollout"


def _validator(fields: dict) -> dict:
    return {
        "$jsonSchema": {
            "bsonType": "object",
            "additionalProperties": False,
            "required": ["_id", *fields],
            "properties": {"_id": {}, **fields},
        }
    }


COLLECTION_VALIDATORS = {
    "server_metric_days": _validator(
        {
            "server_id": {"bsonType": "binData"},
            "day": {"bsonType": "date"},
            "messages_sent": {"bsonType": "long", "minimum": 0},
        }
    ),
    "server_activity_days": _validator(
        {
            "server_id": {"bsonType": "binData"},
            "day": {"bsonType": "date"},
            "user_id": {"bsonType": "binData"},
        }
    ),
    "server_metrics_state": _validator({"started_at": {"bsonType": "date"}}),
}
INDEXES = {
    "server_metric_days": (
        {"keys": [("server_id", 1), ("day", 1)], "name": "uq_server_metric_day", "unique": True},
    ),
    "server_activity_days": (
        {
            "keys": [("server_id", 1), ("day", 1), ("user_id", 1)],
            "name": "uq_server_activity_day",
            "unique": True,
        },
    ),
}


async def upgrade(database) -> None:
    """Create strict collections and unique day keys without backfilling guesses.

    A retry validates existing schemas and preserves the first cutover timestamp.
    Scoped rows are removable only as part of terminal server purge; global usage
    collections keep their stronger aggregate-retention privileges.
    """
    for name, validator in COLLECTION_VALIDATORS.items():
        options = await _collection_options(database, name)
        if options is None:
            await database.create_collection(
                name, validator=validator, validationLevel="strict", validationAction="error"
            )
        else:
            _assert_collection_definition(name, options, validator)
    for collection, indexes in INDEXES.items():
        for index in indexes:
            await database[collection].create_index(
                index["keys"], name=index["name"], unique=index["unique"]
            )
    await database.server_metrics_state.update_one(
        {"_id": "server"}, {"$setOnInsert": {"started_at": datetime.now(UTC)}}, upsert=True
    )
