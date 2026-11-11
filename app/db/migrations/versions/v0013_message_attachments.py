"""Create durable private attachments and widen channel/private message validators.

Historical messages omit both additive fields and read as empty lists. Metadata
is never TTL-deleted: durable cleanup must remove provider bytes first. Existing
migration files are immutable; validator replacement accepts only known revisions.
"""

from copy import deepcopy

from app.db.migrations.versions.v0001_message_storage import (
    _assert_collection_definition,
    _collection_options,
)
from app.db.migrations.versions.v0009_direct_messages import MESSAGES_VALIDATOR as PREVIOUS_DIRECT
from app.db.migrations.versions.v0011_message_mentions import (
    MESSAGES_VALIDATOR as PREVIOUS_CHANNEL,
)
from app.db.migrations.versions.v0011_message_mentions import (
    _replace_known_validator,
)

VERSION = "0013_message_attachments"
DESCRIPTION = "add private attachment reservations, lifecycle indexes and message references"
UUID = {"bsonType": "binData"}
NULL_UUID = {"bsonType": ["binData", "null"]}
DATE = {"bsonType": "date"}
MIME = {"enum": ["image/jpeg", "image/png", "image/webp", "application/pdf"]}
REFERENCE = {
    "bsonType": "object",
    "additionalProperties": False,
    "required": ["id", "filename", "content_type", "size", "url"],
    "properties": {
        "id": UUID,
        "filename": {"bsonType": "string", "minLength": 1, "maxLength": 255},
        "content_type": MIME,
        "size": {"bsonType": "int", "minimum": 1, "maximum": 10485760},
        "url": {
            "bsonType": "string",
            "pattern": r"^/api/v1/messages/attachments/[0-9a-f-]{36}/content$",
        },
    },
}
REFERENCES = {"bsonType": "array", "maxItems": 5, "items": REFERENCE}
IDS = {"bsonType": "array", "maxItems": 5, "uniqueItems": True, "items": UUID}
FIELDS = {
    "_id": UUID,
    "owner_id": UUID,
    "client_message_id": UUID,
    "channel_id": NULL_UUID,
    "server_id": NULL_UUID,
    "recipient_id": NULL_UUID,
    "message_id": NULL_UUID,
    "filename": REFERENCE["properties"]["filename"],
    "content_type": MIME,
    "size": REFERENCE["properties"]["size"],
    "sha256": {"bsonType": "string", "pattern": "^[0-9a-f]{64}$"},
    "object_id": {
        "bsonType": "string",
        "pattern": r"^attachment-[0-9a-f-]{36}\.(jpg|png|webp|pdf)$",
    },
    "provider": {"enum": ["local", "cloudinary"]},
    "state": {"enum": ["reserved", "uploading", "ready", "attached", "cleanup", "deleted"]},
    "created_at": DATE,
    "expires_at": DATE,
    "available_at": DATE,
    "lease_until": DATE,
    "lease_id": NULL_UUID,
    "attempts": {"bsonType": "int", "minimum": 0},
}
VALIDATOR = {
    "$jsonSchema": {
        "bsonType": "object",
        "additionalProperties": False,
        "required": list(FIELDS),
        "properties": FIELDS,
    }
}
INDEXES = (
    {"keys": [("object_id", 1)], "name": "uq_attachment_object", "unique": True},
    {
        "keys": [("state", 1), ("lease_until", 1), ("expires_at", 1), ("available_at", 1)],
        "name": "ix_attachment_lifecycle",
    },
    {"keys": [("message_id", 1), ("state", 1)], "name": "ix_attachment_message"},
    {"keys": [("server_id", 1), ("state", 1), ("channel_id", 1)], "name": "ix_attachment_scope"},
)


def widen(previous):
    """Permit empty active text only with files, and forbid files on tombstones."""
    result = deepcopy(previous)
    schema = result["$jsonSchema"]
    schema["properties"].update(attachments=REFERENCES, attachment_ids=IDS)
    schema["properties"]["content"] = {"bsonType": ["string", "null"], "maxLength": 2000}
    for branch in schema["oneOf"]:
        content = branch["properties"]["content"]
        if content.get("bsonType") == "string":
            branch["properties"]["content"] = {"bsonType": "string", "maxLength": 2000}
        else:
            branch["properties"]["attachments"] = {"maxItems": 0}
    schema["allOf"] = [
        {
            "anyOf": [
                {"properties": {"content": {"bsonType": "null"}}},
                {"properties": {"content": {"bsonType": "string", "pattern": r"(*UCP)\S"}}},
                {"required": ["attachments"], "properties": {"attachments": {"minItems": 1}}},
            ]
        }
    ]
    return result


MESSAGES_VALIDATOR = widen(PREVIOUS_CHANNEL)
DIRECT_MESSAGES_VALIDATOR = widen(PREVIOUS_DIRECT)


async def upgrade(database):
    """Apply idempotent additive steps; no data rewrite or provider call is involved."""
    options = await _collection_options(database, "message_attachments")
    if options is None:
        await database.create_collection(
            "message_attachments",
            validator=VALIDATOR,
            validationLevel="strict",
            validationAction="error",
        )
    else:
        _assert_collection_definition("message_attachments", options, VALIDATOR)
    for index in INDEXES:
        await database.message_attachments.create_index(
            index["keys"], **{key: value for key, value in index.items() if key != "keys"}
        )
    for name, previous, expected in (
        ("messages", PREVIOUS_CHANNEL, MESSAGES_VALIDATOR),
        ("direct_messages", PREVIOUS_DIRECT, DIRECT_MESSAGES_VALIDATOR),
    ):
        await _replace_known_validator(
            database, collection=name, previous=previous, expected=expected
        )
