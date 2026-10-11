"""Add the durable server deletion fence, acknowledgement, and purge indexes."""

from collections.abc import Mapping
from copy import deepcopy

from pymongo import ASCENDING
from pymongo.asynchronous.database import AsyncDatabase

from app.db.migrations.versions.v0001_message_storage import (
    MESSAGE_OUTBOX_VALIDATOR as V1_OUTBOX_VALIDATOR,
)

VERSION = "0003_server_deletion"
DESCRIPTION = "add server deletion fencing and purge acknowledgement"

_UUID = {"bsonType": "binData"}
_NULLABLE_UUID = {"bsonType": ["binData", "null"]}
_DATE = {"bsonType": "date"}
_NULLABLE_DATE = {"bsonType": ["date", "null"]}

SERVER_STREAMS_VALIDATOR: dict[str, object] = {
    "$jsonSchema": {
        "bsonType": "object",
        "additionalProperties": False,
        "required": [
            "_id",
            "write_guard",
            "last_message_at",
            "created_at",
            "deleted_at",
            "deletion_event_id",
            "history_purged_at",
            "purge_event_id",
        ],
        "properties": {
            "_id": _UUID,
            "write_guard": _UUID,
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

SERVER_HISTORY_DELETED_PAYLOAD = {
    "bsonType": "object",
    "additionalProperties": False,
    "required": ["server_id", "deletion_event_id", "purged_at"],
    "properties": {
        "server_id": _UUID,
        "deletion_event_id": _UUID,
        "purged_at": _DATE,
    },
}

MESSAGE_OUTBOX_VALIDATOR: dict[str, object] = deepcopy(V1_OUTBOX_VALIDATOR)
_OUTBOX_SCHEMA = MESSAGE_OUTBOX_VALIDATOR["$jsonSchema"]
_OUTBOX_SCHEMA["required"].remove("channel_id")
_OUTBOX_SCHEMA["properties"]["event_type"]["enum"].append(
    "communications.server_history_deleted.v1"
)
_EVENT_RULES = _OUTBOX_SCHEMA["allOf"][0]["oneOf"]
for _rule in _EVENT_RULES:
    _rule["required"] = ["channel_id"]
_EVENT_RULES.append(
    {
        "not": {"required": ["channel_id"]},
        "properties": {
            "event_type": {"enum": ["communications.server_history_deleted.v1"]},
            "payload": SERVER_HISTORY_DELETED_PAYLOAD,
        },
    }
)

INDEXES: dict[str, tuple[dict[str, object], ...]] = {
    "server_streams": (
        {
            "name": "ix_server_streams_pending_purge",
            "keys": (("deleted_at", ASCENDING), ("_id", ASCENDING)),
            "partialFilterExpression": {
                "deleted_at": {"$type": "date"},
                "deletion_event_id": {"$type": "binData"},
                "history_purged_at": None,
                "purge_event_id": None,
            },
        },
    ),
    "channel_streams": (
        {
            "name": "ix_channel_streams_server",
            "keys": (("server_id", ASCENDING), ("_id", ASCENDING)),
        },
    ),
    "messages": (
        {
            "name": "ix_messages_server",
            "keys": (("server_id", ASCENDING), ("_id", ASCENDING)),
        },
    ),
    "message_outbox": (
        {
            "name": "ix_message_outbox_server_event",
            "keys": (("server_id", ASCENDING), ("event_type", ASCENDING), ("_id", ASCENDING)),
        },
    ),
}


async def _collection_options(database: AsyncDatabase, name: str) -> Mapping[str, object] | None:
    result = await database.command({"listCollections": 1, "filter": {"name": name}})
    collections = result["cursor"]["firstBatch"]
    if not collections:
        return None
    return collections[0].get("options", {})


def _assert_collection_options(name: str, options: Mapping[str, object]) -> None:
    incompatible = set(options).intersection({"capped", "timeseries", "clusteredIndex"})
    if (
        options.get("validationLevel", "strict") != "strict"
        or options.get("validationAction", "error") != "error"
        or options.get("collation") is not None
        or incompatible
    ):
        raise RuntimeError(f"collection {name!r} has incompatible options")


def _assert_index_definition(
    name: str,
    current: Mapping[str, object],
    expected: Mapping[str, object],
) -> None:
    raw_keys = current["key"]
    current_keys = list(raw_keys.items()) if hasattr(raw_keys, "items") else list(raw_keys)
    if (
        current_keys != list(expected["keys"])
        or bool(current.get("unique", False)) != bool(expected.get("unique", False))
        or current.get("partialFilterExpression") != expected.get("partialFilterExpression")
        or current.get("expireAfterSeconds") != expected.get("expireAfterSeconds")
        or current.get("collation") is not None
        or current.get("sparse", False)
        or current.get("hidden", False)
    ):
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
        await collection.create_index(list(expected["keys"]), name=name, **options)


async def _ensure_server_streams(database: AsyncDatabase) -> None:
    options = await _collection_options(database, "server_streams")
    if options is None:
        await database.create_collection(
            "server_streams",
            validator=deepcopy(SERVER_STREAMS_VALIDATOR),
            validationLevel="strict",
            validationAction="error",
        )
    else:
        _assert_collection_options("server_streams", options)
        if options.get("validator") != SERVER_STREAMS_VALIDATOR:
            raise RuntimeError("server_streams collection has an incompatible validator")
    await _ensure_indexes(database, "server_streams")


async def _upgrade_outbox_validator(database: AsyncDatabase) -> None:
    options = await _collection_options(database, "message_outbox")
    if options is None:
        raise RuntimeError("message_outbox collection is missing before server deletion migration")
    _assert_collection_options("message_outbox", options)
    current = options.get("validator")
    if current == MESSAGE_OUTBOX_VALIDATOR:
        return
    if current != V1_OUTBOX_VALIDATOR:
        raise RuntimeError("message_outbox collection has an unknown validator")
    await database.command(
        {
            "collMod": "message_outbox",
            "validator": deepcopy(MESSAGE_OUTBOX_VALIDATOR),
            "validationLevel": "strict",
            "validationAction": "error",
        }
    )
    updated = await _collection_options(database, "message_outbox")
    if updated is None:
        raise RuntimeError("message_outbox collection disappeared during migration")
    _assert_collection_options("message_outbox", updated)
    if updated.get("validator") != MESSAGE_OUTBOX_VALIDATOR:
        raise RuntimeError("message_outbox server deletion validator was not applied")


async def upgrade(database: AsyncDatabase) -> None:
    """Install the terminal server fence and bounded server-purge access paths."""
    await _upgrade_outbox_validator(database)
    await _ensure_server_streams(database)
    for collection_name in ("channel_streams", "messages", "message_outbox"):
        await _ensure_indexes(database, collection_name)
