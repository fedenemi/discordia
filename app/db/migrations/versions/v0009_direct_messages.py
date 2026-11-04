"""Add private message collections without altering channel validators or purge scopes."""

from app.db.migrations.versions.v0001_message_storage import (
    _assert_collection_definition,
    _collection_options,
)

VERSION = "0009_direct_messages"
DESCRIPTION = "create private conversations, idempotent messages and bounded history indexes"
UUID = {"bsonType": "binData"}
DATE = {"bsonType": "date"}


def _schema(fields: dict) -> dict:
    return {
        "$jsonSchema": {
            "bsonType": "object",
            "additionalProperties": False,
            "required": list(fields),
            "properties": fields,
        }
    }


CONVERSATIONS_VALIDATOR = _schema(
    {
        "_id": UUID,
        "pair_key": {"bsonType": "string", "pattern": r"^[0-9a-f-]{36}:[0-9a-f-]{36}$"},
        "participants": {
            "bsonType": "array",
            "minItems": 2,
            "maxItems": 2,
            "uniqueItems": True,
            "items": UUID,
        },
        "created_at": DATE,
        "updated_at": DATE,
        "last_sequence": {"bsonType": "long", "minimum": 1},
    }
)
MESSAGES_VALIDATOR = _schema(
    {
        "_id": UUID,
        "conversation_id": UUID,
        "author_id": UUID,
        "recipient_id": UUID,
        "client_message_id": UUID,
        "digest": {"bsonType": "string", "pattern": "^[0-9a-f]{64}$"},
        "sequence": {"bsonType": "long", "minimum": 1},
        "content": {"bsonType": ["string", "null"], "minLength": 1, "maxLength": 2000},
        "created_at": DATE,
        "revision": {"bsonType": "long", "minimum": 0},
    }
)
MESSAGES_VALIDATOR["$jsonSchema"]["properties"].update({"edited_at": DATE, "deleted_at": DATE})
MESSAGES_VALIDATOR["$jsonSchema"]["oneOf"] = [
    {
        "properties": {"content": {"bsonType": "string", "pattern": r"(*UCP)\S"}},
        "not": {"required": ["deleted_at"]},
    },
    {
        "required": ["deleted_at"],
        "properties": {"content": {"bsonType": "null"}, "revision": {"minimum": 1}},
    },
]
COLLECTION_VALIDATORS = {
    "direct_conversations": CONVERSATIONS_VALIDATOR,
    "direct_messages": MESSAGES_VALIDATOR,
}
INDEXES = {
    "direct_conversations": (
        {"keys": [("pair_key", 1)], "name": "uq_direct_pair", "unique": True},
        {
            "keys": [("participants", 1), ("created_at", -1), ("_id", -1)],
            "name": "ix_direct_participant_page",
            "unique": False,
        },
    ),
    "direct_messages": (
        {
            "keys": [("author_id", 1), ("client_message_id", 1)],
            "name": "uq_direct_attempt",
            "unique": True,
        },
        {
            "keys": [("conversation_id", 1), ("sequence", 1)],
            "name": "uq_direct_sequence",
            "unique": True,
        },
    ),
}


async def upgrade(database) -> None:
    """Create strict collections and indexed uniqueness before accepting private sends.

    No historical rows are copied. Reexecution verifies existing validators instead
    of silently weakening them. Deployment must reconcile the runtime role first.
    """
    for name, validator in COLLECTION_VALIDATORS.items():
        options = await _collection_options(database, name)
        if options is None:
            await database.create_collection(
                name, validator=validator, validationLevel="strict", validationAction="error"
            )
        else:
            _assert_collection_definition(name, options, validator)
        for index in INDEXES[name]:
            await database[name].create_index(
                index["keys"], name=index["name"], unique=index["unique"]
            )
