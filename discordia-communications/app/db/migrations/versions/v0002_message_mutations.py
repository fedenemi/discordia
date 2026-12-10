"""Allow legacy, edited, and redacted messages in one strict MongoDB schema.

The existing collection keeps creation sequence indexes unchanged. Mutation dates
are optional so old rows and writers remain valid while the new service version is
rolled out; a deleted row must lose its content before it can pass validation.
"""

from collections.abc import Mapping
from copy import deepcopy

from pymongo.asynchronous.database import AsyncDatabase

from app.db.migrations.versions.v0001_message_storage import MESSAGES_VALIDATOR as V1_VALIDATOR

VERSION = "0002_message_mutations"
DESCRIPTION = "allow edited messages and redacted deletion tombstones"

MESSAGES_VALIDATOR: dict[str, object] = deepcopy(V1_VALIDATOR)
_SCHEMA = MESSAGES_VALIDATOR["$jsonSchema"]
_PROPERTIES = _SCHEMA["properties"]
_ACTIVE_CONTENT = deepcopy(_PROPERTIES["content"])
_PROPERTIES["content"] = {"bsonType": ["string", "null"]}
_PROPERTIES["edited_at"] = {"bsonType": ["date", "null"]}
_PROPERTIES["deleted_at"] = {"bsonType": ["date", "null"]}
_PROPERTIES["revision"] = {"bsonType": "int", "minimum": 0}
_SCHEMA["oneOf"] = [
    {
        "properties": {
            "content": _ACTIVE_CONTENT,
            "edited_at": {"bsonType": "null"},
            "deleted_at": {"bsonType": "null"},
            "revision": {"enum": [0]},
        }
    },
    {
        "required": ["edited_at", "revision"],
        "properties": {
            "content": _ACTIVE_CONTENT,
            "edited_at": {"bsonType": "date"},
            "deleted_at": {"bsonType": "null"},
            "revision": {"bsonType": "int", "minimum": 1},
        },
    },
    {
        "required": ["deleted_at", "revision"],
        "properties": {
            "content": {"bsonType": "null"},
            "deleted_at": {"bsonType": "date"},
            "revision": {"bsonType": "int", "minimum": 1},
        },
    },
]


async def _collection_options(database: AsyncDatabase) -> Mapping[str, object]:
    result = await database.command({"listCollections": 1, "filter": {"name": "messages"}})
    collections = result["cursor"]["firstBatch"]
    if not collections:
        raise RuntimeError("messages collection is missing before mutation migration")
    return collections[0].get("options", {})


def _assert_collection_options(options: Mapping[str, object]) -> None:
    if (
        options.get("validationLevel", "strict") != "strict"
        or options.get("validationAction", "error") != "error"
        or options.get("collation") is not None
        or set(options).intersection({"capped", "timeseries", "clusteredIndex"})
    ):
        raise RuntimeError("messages collection has incompatible options")


async def upgrade(database: AsyncDatabase) -> None:
    """Widen only the messages validator and verify the resulting definition.

    The migration changes no documents or indexes, so a retry after a completed
    collMod is harmless. Unknown validators fail closed instead of replacing a
    concurrent or manually installed contract.
    """
    options = await _collection_options(database)
    _assert_collection_options(options)
    current = options.get("validator")
    if current == MESSAGES_VALIDATOR:
        return
    if current != V1_VALIDATOR:
        raise RuntimeError("messages collection has an unknown validator")

    await database.command(
        {
            "collMod": "messages",
            "validator": deepcopy(MESSAGES_VALIDATOR),
            "validationLevel": "strict",
            "validationAction": "error",
        }
    )
    updated = await _collection_options(database)
    _assert_collection_options(updated)
    if updated.get("validator") != MESSAGES_VALIDATOR:
        raise RuntimeError("messages collection mutation validator was not applied")
