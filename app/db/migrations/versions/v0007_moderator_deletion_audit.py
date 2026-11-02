"""Retain moderator deletion identity and its durable audit outbox intent."""

from collections.abc import Mapping
from copy import deepcopy

from pymongo.asynchronous.database import AsyncDatabase

from app.db.migrations.versions.v0002_message_mutations import (
    MESSAGES_VALIDATOR as V2_MESSAGES_VALIDATOR,
)
from app.db.migrations.versions.v0003_server_deletion import (
    MESSAGE_OUTBOX_VALIDATOR as V3_OUTBOX_VALIDATOR,
)

VERSION = "0007_moderator_deletion_audit"
DESCRIPTION = "retain audited moderator message deletions"

_UUID = {"bsonType": "binData"}
_DATE = {"bsonType": "date"}
_AUDIT_EVENT_TYPE = "communications.message_deleted_by_moderator.v1"
_AUDIT_FIELDS_ABSENT = {
    "not": {
        "anyOf": [
            {"required": ["deleted_by_user_id"]},
            {"required": ["moderation_event_id"]},
        ]
    }
}

MESSAGES_VALIDATOR: dict[str, object] = deepcopy(V2_MESSAGES_VALIDATOR)
_MESSAGE_SCHEMA = MESSAGES_VALIDATOR["$jsonSchema"]
_MESSAGE_SCHEMA["properties"].update(
    deleted_by_user_id=_UUID,
    moderation_event_id=_UUID,
)
for _state in _MESSAGE_SCHEMA["oneOf"]:
    _state.update(deepcopy(_AUDIT_FIELDS_ABSENT))
_MODERATOR_TOMBSTONE = deepcopy(_MESSAGE_SCHEMA["oneOf"][2])
_MODERATOR_TOMBSTONE.pop("not")
_MODERATOR_TOMBSTONE["required"] = [
    "deleted_at",
    "revision",
    "deleted_by_user_id",
    "moderation_event_id",
]
_MESSAGE_SCHEMA["oneOf"].append(_MODERATOR_TOMBSTONE)

MODERATOR_DELETION_PAYLOAD = {
    "bsonType": "object",
    "additionalProperties": False,
    "required": [
        "server_id",
        "channel_id",
        "message_id",
        "actor_user_id",
        "target_user_id",
        "deleted_at",
    ],
    "properties": {
        "server_id": _UUID,
        "channel_id": _UUID,
        "message_id": _UUID,
        "actor_user_id": _UUID,
        "target_user_id": _UUID,
        "deleted_at": _DATE,
    },
}

MESSAGE_OUTBOX_VALIDATOR: dict[str, object] = deepcopy(V3_OUTBOX_VALIDATOR)
_OUTBOX_SCHEMA = MESSAGE_OUTBOX_VALIDATOR["$jsonSchema"]
_OUTBOX_SCHEMA["properties"]["event_type"]["enum"].append(_AUDIT_EVENT_TYPE)
_OUTBOX_SCHEMA["allOf"][0]["oneOf"].append(
    {
        "required": ["channel_id"],
        "properties": {
            "event_type": {"enum": [_AUDIT_EVENT_TYPE]},
            "payload": MODERATOR_DELETION_PAYLOAD,
        },
    }
)


async def _collection_options(database: AsyncDatabase, name: str) -> Mapping[str, object]:
    result = await database.command({"listCollections": 1, "filter": {"name": name}})
    collections = result["cursor"]["firstBatch"]
    if not collections:
        raise RuntimeError(f"{name} collection is missing before moderation audit migration")
    return collections[0].get("options", {})


def _assert_collection_options(name: str, options: Mapping[str, object]) -> None:
    """Reject collection modes that would weaken strict audit storage."""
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
        raise RuntimeError(f"{collection} moderation audit validator was not applied")


async def upgrade(database: AsyncDatabase) -> None:
    """Admit only new exact audit facts without fabricating historical actors.

    MongoDB cannot transact validator changes across collections. Each step accepts
    its previous or final definition so a retry after partial DDL completion is safe.
    Existing author and legacy tombstones remain unchanged and valid.
    """
    await _replace_known_validator(
        database,
        collection="messages",
        previous=V2_MESSAGES_VALIDATOR,
        expected=MESSAGES_VALIDATOR,
    )
    await _replace_known_validator(
        database,
        collection="message_outbox",
        previous=V3_OUTBOX_VALIDATOR,
        expected=MESSAGE_OUTBOX_VALIDATOR,
    )
