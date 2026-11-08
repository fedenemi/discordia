"""Create shared private-call control metadata, atomic reservations and retention."""

from app.db.migrations.versions.v0001_message_storage import (
    _assert_collection_definition,
    _collection_options,
)

VERSION = "0010_private_calls"
DESCRIPTION = "reserve private-call participants and coordinate endpoint lifecycles"
UUID = {"bsonType": "binData"}
DATE = {"bsonType": "date"}
NULLABLE_UUID = {"bsonType": ["binData", "null"]}
NULLABLE_DATE = {"bsonType": ["date", "null"]}
LIVE_FILTER = {"state": {"$in": ["ringing", "active"]}}
FIELDS = {
    "_id": UUID,
    "conversation_id": UUID,
    "request_id": UUID,
    "caller_id": UUID,
    "callee_id": UUID,
    "caller_endpoint": UUID,
    "callee_endpoint": NULLABLE_UUID,
    "participants": {
        "bsonType": "array",
        "minItems": 2,
        "maxItems": 2,
        "uniqueItems": True,
        "items": UUID,
    },
    "state": {"enum": ["ringing", "active", "ended"]},
    "revision": {"bsonType": "long", "minimum": 0},
    "created_at": DATE,
    "ring_deadline": DATE,
    "caller_expires_at": DATE,
    "callee_expires_at": NULLABLE_DATE,
    "expires_at": DATE,
    "ended_at": NULLABLE_DATE,
    "purge_at": NULLABLE_DATE,
    "reason": {
        "enum": [
            None,
            "rejected",
            "cancelled",
            "hung_up",
            "no_answer",
            "disconnected",
            "transport_unavailable",
        ]
    },
}
VALIDATOR = {
    "$jsonSchema": {
        "bsonType": "object",
        "additionalProperties": False,
        "required": list(FIELDS),
        "properties": FIELDS,
        "oneOf": [
            {
                "properties": {
                    "state": {"enum": ["ringing"]},
                    "callee_endpoint": {"bsonType": "null"},
                    "callee_expires_at": {"bsonType": "null"},
                    "reason": {"bsonType": "null"},
                    "ended_at": {"bsonType": "null"},
                    "purge_at": {"bsonType": "null"},
                }
            },
            {
                "properties": {
                    "state": {"enum": ["active"]},
                    "callee_endpoint": UUID,
                    "callee_expires_at": DATE,
                    "reason": {"bsonType": "null"},
                    "ended_at": {"bsonType": "null"},
                    "purge_at": {"bsonType": "null"},
                }
            },
            {
                "properties": {
                    "state": {"enum": ["ended"]},
                    "ended_at": DATE,
                    "purge_at": DATE,
                    "reason": {"bsonType": "string"},
                }
            },
        ],
    }
}
INDEXES = (
    {
        "keys": [("caller_id", 1), ("request_id", 1)],
        "name": "uq_private_call_attempt",
        "unique": True,
    },
    {
        "keys": [("participants", 1)],
        "name": "uq_private_call_participant",
        "unique": True,
        "partialFilterExpression": LIVE_FILTER,
    },
    {"keys": [("state", 1), ("expires_at", 1)], "name": "ix_private_call_expiry"},
    {"keys": [("purge_at", 1)], "name": "ttl_private_call_cleanup", "expireAfterSeconds": 0},
)


async def upgrade(database) -> None:
    """Add one collection without modifying messages, sessions or prior migrations.

    Each live document indexes both users, making overlapping calls fail in a single
    atomic insert. Terminal records leave that index and expire after their retry
    retention window. Reexecution refuses an incompatible validator or index.
    """
    options = await _collection_options(database, "private_calls")
    if options is None:
        await database.create_collection(
            "private_calls", validator=VALIDATOR, validationLevel="strict", validationAction="error"
        )
    else:
        _assert_collection_definition("private_calls", options, VALIDATOR)
    for index in INDEXES:
        await database["private_calls"].create_index(
            index["keys"], **{key: value for key, value in index.items() if key != "keys"}
        )
