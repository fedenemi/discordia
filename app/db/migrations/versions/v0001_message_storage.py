"""Create the initial Communications message storage contract."""

from collections.abc import Mapping
from copy import deepcopy

from pymongo import ASCENDING
from pymongo.asynchronous.database import AsyncDatabase

VERSION = "0001_message_storage"
DESCRIPTION = "create channel streams, messages, and message outbox"

_UUID = {"bsonType": "binData"}
_NULLABLE_UUID = {"bsonType": ["binData", "null"]}
_DATE = {"bsonType": "date"}
_NULLABLE_DATE = {"bsonType": ["date", "null"]}

CHANNEL_STREAMS_VALIDATOR: dict[str, object] = {
    "$jsonSchema": {
        "bsonType": "object",
        "additionalProperties": False,
        "required": [
            "_id",
            "server_id",
            "last_sequence",
            "last_message_at",
            "created_at",
            "deleted_at",
            "deletion_event_id",
            "history_purged_at",
            "purge_event_id",
        ],
        "properties": {
            "_id": _UUID,
            "server_id": _UUID,
            "last_sequence": {"bsonType": "long", "minimum": 0},
            "last_message_at": _NULLABLE_DATE,
            "created_at": _DATE,
            "deleted_at": _NULLABLE_DATE,
            "deletion_event_id": _NULLABLE_UUID,
            "history_purged_at": _NULLABLE_DATE,
            "purge_event_id": _NULLABLE_UUID,
        },
        "oneOf": [
            {
                "properties": {
                    "deleted_at": {"bsonType": "null"},
                    "deletion_event_id": {"bsonType": "null"},
                    "history_purged_at": {"bsonType": "null"},
                    "purge_event_id": {"bsonType": "null"},
                }
            },
            {
                "properties": {
                    "deleted_at": _DATE,
                    "deletion_event_id": _UUID,
                    "history_purged_at": {"bsonType": "null"},
                    "purge_event_id": {"bsonType": "null"},
                }
            },
            {
                "properties": {
                    "deleted_at": _DATE,
                    "deletion_event_id": _UUID,
                    "history_purged_at": _DATE,
                    "purge_event_id": _UUID,
                }
            },
        ],
    }
}

MESSAGES_VALIDATOR: dict[str, object] = {
    "$jsonSchema": {
        "bsonType": "object",
        "additionalProperties": False,
        "required": [
            "_id",
            "server_id",
            "channel_id",
            "author_id",
            "client_message_id",
            "sequence",
            "content",
            "created_at",
        ],
        "properties": {
            "_id": _UUID,
            "server_id": _UUID,
            "channel_id": _UUID,
            "author_id": _UUID,
            "client_message_id": _UUID,
            "sequence": {"bsonType": "long", "minimum": 1},
            "content": {
                "bsonType": "string",
                "minLength": 1,
                "maxLength": 2000,
                "pattern": r"(*UCP)\S",
            },
            "created_at": _DATE,
        },
    }
}

MESSAGE_CREATED_PAYLOAD = {
    "bsonType": "object",
    "additionalProperties": False,
    "required": [
        "server_id",
        "channel_id",
        "message_id",
        "author_id",
        "sequence",
        "created_at",
    ],
    "properties": {
        "server_id": _UUID,
        "channel_id": _UUID,
        "message_id": _UUID,
        "author_id": _UUID,
        "sequence": {"bsonType": "long", "minimum": 1},
        "created_at": _DATE,
    },
}

HISTORY_DELETED_PAYLOAD = {
    "bsonType": "object",
    "additionalProperties": False,
    "required": [
        "server_id",
        "channel_id",
        "deletion_event_id",
        "purged_at",
    ],
    "properties": {
        "server_id": _UUID,
        "channel_id": _UUID,
        "deletion_event_id": _UUID,
        "purged_at": _DATE,
    },
}

MESSAGE_OUTBOX_VALIDATOR: dict[str, object] = {
    "$jsonSchema": {
        "bsonType": "object",
        "additionalProperties": False,
        "required": [
            "_id",
            "server_id",
            "channel_id",
            "event_type",
            "payload",
            "created_at",
            "status",
            "available_at",
            "lease_id",
            "attempt_count",
            "published_at",
            "failed_at",
            "last_error_code",
            "purge_after",
        ],
        "properties": {
            "_id": _UUID,
            "server_id": _UUID,
            "channel_id": _UUID,
            "event_type": {
                "enum": [
                    "communications.message_created.v1",
                    "communications.channel_history_deleted.v1",
                ]
            },
            "payload": {"bsonType": "object"},
            "created_at": _DATE,
            "status": {"enum": ["pending", "published", "failed"]},
            "available_at": _DATE,
            "lease_id": _NULLABLE_UUID,
            "attempt_count": {"bsonType": "int", "minimum": 0},
            "published_at": _NULLABLE_DATE,
            "failed_at": _NULLABLE_DATE,
            "last_error_code": {
                "bsonType": ["string", "null"],
                "maxLength": 64,
            },
            "purge_after": _NULLABLE_DATE,
        },
        "allOf": [
            {
                "oneOf": [
                    {
                        "properties": {
                            "event_type": {"enum": ["communications.message_created.v1"]},
                            "payload": MESSAGE_CREATED_PAYLOAD,
                        }
                    },
                    {
                        "properties": {
                            "event_type": {"enum": ["communications.channel_history_deleted.v1"]},
                            "payload": HISTORY_DELETED_PAYLOAD,
                        }
                    },
                ]
            },
            {
                "oneOf": [
                    {
                        "properties": {
                            "status": {"enum": ["pending"]},
                            "published_at": {"bsonType": "null"},
                            "failed_at": {"bsonType": "null"},
                            "purge_after": {"bsonType": "null"},
                        }
                    },
                    {
                        "properties": {
                            "status": {"enum": ["published"]},
                            "published_at": _DATE,
                            "failed_at": {"bsonType": "null"},
                            "purge_after": _DATE,
                        }
                    },
                    {
                        "properties": {
                            "status": {"enum": ["failed"]},
                            "published_at": {"bsonType": "null"},
                            "failed_at": _DATE,
                            "purge_after": {"bsonType": "null"},
                        }
                    },
                ]
            },
        ],
    }
}

COLLECTION_VALIDATORS: dict[str, dict[str, object]] = {
    "channel_streams": CHANNEL_STREAMS_VALIDATOR,
    "messages": MESSAGES_VALIDATOR,
    "message_outbox": MESSAGE_OUTBOX_VALIDATOR,
}

INDEXES: dict[str, tuple[dict[str, object], ...]] = {
    "channel_streams": (
        {
            "name": "ix_channel_streams_pending_purge",
            "keys": (("deleted_at", ASCENDING), ("_id", ASCENDING)),
            "partialFilterExpression": {
                "deleted_at": {"$type": "date"},
                "deletion_event_id": {"$type": "binData"},
                "history_purged_at": None,
                "purge_event_id": None,
            },
        },
    ),
    "messages": (
        {
            "name": "uq_messages_channel_sequence",
            "keys": (("channel_id", ASCENDING), ("sequence", ASCENDING)),
            "unique": True,
        },
        {
            "name": "uq_messages_author_client_message",
            "keys": (("author_id", ASCENDING), ("client_message_id", ASCENDING)),
            "unique": True,
        },
    ),
    "message_outbox": (
        {
            "name": "ix_message_outbox_pending_available",
            "keys": (("available_at", ASCENDING), ("_id", ASCENDING)),
            "partialFilterExpression": {"status": "pending"},
        },
        {
            "name": "ix_message_outbox_channel_event",
            "keys": (("channel_id", ASCENDING), ("event_type", ASCENDING), ("_id", ASCENDING)),
        },
        {
            "name": "ix_message_outbox_purge_after_ttl",
            "keys": (("purge_after", ASCENDING),),
            "expireAfterSeconds": 0,
        },
    ),
}


async def _collection_options(database: AsyncDatabase, name: str) -> Mapping[str, object] | None:
    result = await database.command({"listCollections": 1, "filter": {"name": name}})
    collections = result["cursor"]["firstBatch"]
    if not collections:
        return None
    return collections[0].get("options", {})


def _assert_collection_definition(
    name: str,
    options: Mapping[str, object],
    validator: Mapping[str, object],
) -> None:
    incompatible_options = set(options).intersection({"capped", "timeseries", "clusteredIndex"})
    if (
        options.get("validator") != validator
        or options.get("validationLevel", "strict") != "strict"
        or options.get("validationAction", "error") != "error"
        or options.get("collation") is not None
        or incompatible_options
    ):
        raise RuntimeError(f"collection {name!r} has an incompatible validator")


def _assert_index_definition(
    name: str,
    current: Mapping[str, object],
    expected: Mapping[str, object],
) -> None:
    expected_keys = list(expected["keys"])
    raw_keys = current["key"]
    current_keys = list(raw_keys.items()) if hasattr(raw_keys, "items") else list(raw_keys)
    matches = (
        current_keys == expected_keys
        and bool(current.get("unique", False)) == bool(expected.get("unique", False))
        and current.get("partialFilterExpression") == expected.get("partialFilterExpression")
        and current.get("expireAfterSeconds") == expected.get("expireAfterSeconds")
        and current.get("collation") is None
        and not current.get("sparse", False)
        and not current.get("hidden", False)
    )
    if not matches:
        raise RuntimeError(f"index {name!r} has an incompatible definition")


async def _ensure_indexes(database: AsyncDatabase, collection_name: str) -> None:
    collection = database[collection_name]
    current_indexes = await collection.index_information()
    for expected in INDEXES[collection_name]:
        name = str(expected["name"])
        current = current_indexes.get(name)
        if current is not None:
            _assert_index_definition(name, current, expected)
            continue

        options = {
            key: deepcopy(value) for key, value in expected.items() if key not in {"keys", "name"}
        }
        await collection.create_index(
            list(expected["keys"]),
            name=name,
            **options,
        )


async def upgrade(database: AsyncDatabase) -> None:
    """Create or verify the frozen initial collections, validators, and indexes."""
    for name, validator in COLLECTION_VALIDATORS.items():
        options = await _collection_options(database, name)
        if options is None:
            await database.create_collection(
                name,
                validator=deepcopy(validator),
                validationLevel="strict",
                validationAction="error",
            )
        else:
            _assert_collection_definition(name, options, validator)

        await _ensure_indexes(database, name)
