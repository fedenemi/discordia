"""Add optional message mentions and message_mentions_created outbox events.

Widens the strict validators for `messages` and `message_outbox` (DIS-367).
Messages gain an optional `mentions` array containing validated mention items
(`user`, `role`, or `everyone`). Pre-existing documents without `mentions` remain valid
without requiring backfill. Outbox gains the `communications.message_mentions_created.v1`
event type and its strict payload schema.
"""

from collections.abc import Mapping
from copy import deepcopy

from pymongo.asynchronous.database import AsyncDatabase

from app.db.migrations.versions.v0007_moderator_deletion_audit import (
    MESSAGE_OUTBOX_VALIDATOR as PREVIOUS_OUTBOX_VALIDATOR,
)
from app.db.migrations.versions.v0008_message_reactions import (
    MESSAGES_VALIDATOR as PREVIOUS_MESSAGES_VALIDATOR,
)

VERSION = "0011_message_mentions"
DESCRIPTION = "widen message and outbox validators for channel mentions"

_UUID = {"bsonType": "binData"}
_EVENT_TYPE = "communications.message_mentions_created.v1"

MENTION_ITEM_SCHEMA: dict[str, object] = {
    "bsonType": "object",
    "additionalProperties": False,
    "required": ["kind"],
    "properties": {
        "kind": {"enum": ["user", "role", "everyone"]},
        "target_id": {"bsonType": ["binData", "null"]},
    },
    "oneOf": [
        {
            "properties": {
                "kind": {"enum": ["user", "role"]},
                "target_id": _UUID,
            },
        },
        {
            "properties": {
                "kind": {"enum": ["everyone"]},
                "target_id": {"bsonType": "null"},
            },
        },
    ],
}

MESSAGES_VALIDATOR: dict[str, object] = deepcopy(PREVIOUS_MESSAGES_VALIDATOR)
MESSAGES_VALIDATOR["$jsonSchema"]["properties"]["mentions"] = {
    "bsonType": "array",
    "items": MENTION_ITEM_SCHEMA,
}

MESSAGE_MENTIONS_CREATED_PAYLOAD: dict[str, object] = {
    "bsonType": "object",
    "additionalProperties": False,
    "required": [
        "server_id",
        "channel_id",
        "message_id",
        "sequence",
        "recipients",
    ],
    "properties": {
        "server_id": _UUID,
        "channel_id": _UUID,
        "message_id": _UUID,
        "sequence": {"bsonType": "string", "pattern": r"^[1-9][0-9]*$"},
        "recipients": {
            "bsonType": "array",
            "items": {
                "bsonType": "object",
                "additionalProperties": False,
                "required": ["user_id", "membership_id"],
                "properties": {"user_id": _UUID, "membership_id": _UUID},
            },
            "uniqueItems": True,
            "minItems": 1,
            "maxItems": 1000,
        },
    },
}

MESSAGE_OUTBOX_VALIDATOR: dict[str, object] = deepcopy(PREVIOUS_OUTBOX_VALIDATOR)
_OUTBOX_SCHEMA = MESSAGE_OUTBOX_VALIDATOR["$jsonSchema"]
_OUTBOX_SCHEMA["properties"]["event_type"]["enum"].append(_EVENT_TYPE)
_OUTBOX_SCHEMA["allOf"][0]["oneOf"].append(
    {
        "required": ["channel_id"],
        "properties": {
            "event_type": {"enum": [_EVENT_TYPE]},
            "payload": MESSAGE_MENTIONS_CREATED_PAYLOAD,
        },
    }
)


async def _collection_options(database: AsyncDatabase, name: str) -> Mapping[str, object]:
    result = await database.command({"listCollections": 1, "filter": {"name": name}})
    collections = result["cursor"]["firstBatch"]
    if not collections:
        raise RuntimeError(f"{name} collection is missing before message mentions migration")
    return collections[0].get("options", {})


def _assert_collection_options(name: str, options: Mapping[str, object]) -> None:
    """Reject collection modes that would weaken strict schema validation."""
    incompatible = set(options).intersection({"capped", "timeseries", "clusteredIndex"})
    if (
        options.get("validationLevel", "strict") != "strict"
        or options.get("validationAction", "error") != "error"
        or options.get("collation") is not None
        or incompatible
    ):
        raise RuntimeError(f"collection {name!r} has incompatible options")


async def _replace_known_validator(
    database: AsyncDatabase,
    *,
    collection: str,
    previous: dict[str, object],
    expected: dict[str, object],
) -> None:
    """Apply one idempotent validator step and reject unknown concurrent schemas."""
    options = await _collection_options(database, collection)
    _assert_collection_options(collection, options)
    current = options.get("validator")
    if current == expected:
        return
    if current != previous:
        raise RuntimeError(f"{collection} collection has an unknown validator")
    await database.command(
        {
            "collMod": collection,
            "validator": deepcopy(expected),
            "validationLevel": "strict",
            "validationAction": "error",
        }
    )
    updated = await _collection_options(database, collection)
    _assert_collection_options(collection, updated)
    if updated.get("validator") != expected:
        raise RuntimeError(f"{collection} message mentions validator was not applied")


async def upgrade(database: AsyncDatabase) -> None:
    """Widen messages and message_outbox validators idempotently without backfill."""
    await _replace_known_validator(
        database,
        collection="messages",
        previous=PREVIOUS_MESSAGES_VALIDATOR,
        expected=MESSAGES_VALIDATOR,
    )
    await _replace_known_validator(
        database,
        collection="message_outbox",
        previous=PREVIOUS_OUTBOX_VALIDATOR,
        expected=MESSAGE_OUTBOX_VALIDATOR,
    )
