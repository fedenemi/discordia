"""Create shared, expiring socket leases for effective presence."""

from app.db.migrations.versions.v0001_message_storage import (
    _assert_collection_definition,
    _collection_options,
)

VERSION = "0012_activity_presence"
DESCRIPTION = "coordinate expiring presence connections across instances"
FIELDS = {
    "_id": {"bsonType": "binData"},
    "user_id": {"bsonType": "binData"},
    "session_id": {"bsonType": "binData"},
    "process_id": {"bsonType": "binData"},
    "last_interaction_at": {"bsonType": ["date", "null"]},
    "expires_at": {"bsonType": "date"},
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
    {"keys": [("user_id", 1), ("expires_at", 1)], "name": "ix_presence_user_expiry"},
    {"keys": [("expires_at", 1)], "name": "ttl_presence_expiry", "expireAfterSeconds": 0},
)


async def upgrade(database) -> None:
    """Create only the lease collection and reject an incompatible existing schema.

    TTL bounds storage after a process dies; live queries independently filter by
    expiry because MongoDB's TTL cleanup is asynchronous. The migration identity,
    never the runtime identity, owns the validator and indexes.
    """
    options = await _collection_options(database, "presence_connections")
    if options is None:
        await database.create_collection(
            "presence_connections",
            validator=VALIDATOR,
            validationLevel="strict",
            validationAction="error",
        )
    else:
        _assert_collection_definition("presence_connections", options, VALIDATOR)
    for index in INDEXES:
        await database["presence_connections"].create_index(
            index["keys"], **{key: value for key, value in index.items() if key != "keys"}
        )
