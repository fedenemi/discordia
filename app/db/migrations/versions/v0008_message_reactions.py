"""Create separate reaction memberships without rewriting legacy message rows.

The message validator gains only an optional independent reaction revision. Applied
migrations stay immutable. Retrying a partial migration accepts only the known old
or new validator and verifies the collection definition before creating indexes.
"""

from copy import deepcopy

from app.db.migrations.versions.v0001_message_storage import (
    _assert_collection_definition,
    _collection_options,
)
from app.db.migrations.versions.v0002_message_mutations import (
    _assert_collection_options,
)
from app.db.migrations.versions.v0002_message_mutations import (
    _collection_options as message_options,
)
from app.db.migrations.versions.v0007_moderator_deletion_audit import (
    MESSAGES_VALIDATOR as PREVIOUS_MESSAGES_VALIDATOR,
)

VERSION = "0008_message_reactions"
DESCRIPTION = "store independent Unicode message reactions and revisions"
MESSAGES_VALIDATOR = deepcopy(PREVIOUS_MESSAGES_VALIDATOR)
MESSAGES_VALIDATOR["$jsonSchema"]["properties"]["reactions_revision"] = {
    "bsonType": ["int", "long"],
    "minimum": 0,
}
REACTIONS_VALIDATOR = {
    "$jsonSchema": {
        "bsonType": "object",
        "additionalProperties": False,
        "required": [
            "_id",
            "server_id",
            "channel_id",
            "message_id",
            "user_id",
            "emoji_key",
            "created_at",
        ],
        "properties": {
            **{
                key: {"bsonType": "binData"}
                for key in ("_id", "server_id", "channel_id", "message_id", "user_id")
            },
            "emoji_key": {"bsonType": "string", "minLength": 1, "maxLength": 64},
            "created_at": {"bsonType": "date"},
        },
    }
}
REACTION_INDEXES = (
    {
        "keys": [("message_id", 1), ("user_id", 1), ("emoji_key", 1)],
        "name": "uq_message_user_emoji",
        "unique": True,
    },
    {
        "keys": [("channel_id", 1), ("server_id", 1)],
        "name": "ix_reaction_channel_server",
        "unique": False,
    },
    {"keys": [("server_id", 1)], "name": "ix_reaction_server", "unique": False},
)


async def upgrade(database) -> None:
    """Preserve all message contents while installing strict reaction storage.

    A known preceding validator is widened once. Unexpected definitions fail
    rather than silently replacing a manually changed schema. No data backfill
    is necessary because absent reaction revisions are interpreted as zero.
    """
    options = await message_options(database)
    _assert_collection_options(options)
    if options.get("validator") not in (PREVIOUS_MESSAGES_VALIDATOR, MESSAGES_VALIDATOR):
        raise RuntimeError("messages collection has an unknown validator")
    await database.command(
        {
            "collMod": "messages",
            "validator": MESSAGES_VALIDATOR,
            "validationLevel": "strict",
            "validationAction": "error",
        }
    )
    options = await _collection_options(database, "message_reactions")
    if options is None:
        await database.create_collection(
            "message_reactions",
            validator=REACTIONS_VALIDATOR,
            validationLevel="strict",
            validationAction="error",
        )
    else:
        _assert_collection_definition("message_reactions", options, REACTIONS_VALIDATOR)
    for index in REACTION_INDEXES:
        await database.message_reactions.create_index(
            index["keys"], name=index["name"], unique=index["unique"]
        )
