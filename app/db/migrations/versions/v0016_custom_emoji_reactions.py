"""Admit custom server emoji reactions in the strict message_reactions validator.

Custom memberships use ``emoji_key = "custom:<uuid>"`` and must carry the immutable
``emoji_name`` that Servers confirmed when the reaction was added. Keeping the name
beside each membership lets history and events render a reaction after Servers
deletes the emoji. Unicode memberships keep their existing shape and must not carry
a name, so existing rows remain valid without a backfill. Indexes are unchanged:
the custom key fits the existing unique message/user/emoji membership key.
"""

from copy import deepcopy

from pymongo.asynchronous.database import AsyncDatabase

from app.db.migrations.versions.v0008_message_reactions import (
    REACTIONS_VALIDATOR as PREVIOUS_REACTIONS_VALIDATOR,
)
from app.db.migrations.versions.v0011_message_mentions import _replace_known_validator

VERSION = "0016_custom_emoji_reactions"
DESCRIPTION = "store custom server emoji reactions with their captured names"

_UUID_TEXT = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
REACTIONS_VALIDATOR = deepcopy(PREVIOUS_REACTIONS_VALIDATOR)
_SCHEMA = REACTIONS_VALIDATOR["$jsonSchema"]
_SCHEMA["properties"]["emoji_name"] = {"bsonType": "string", "pattern": "^[A-Za-z0-9_]{2,32}$"}
_SCHEMA["oneOf"] = [
    {
        "required": ["emoji_name"],
        "properties": {"emoji_key": {"pattern": f"^custom:{_UUID_TEXT}$"}},
    },
    {
        "not": {"required": ["emoji_name"]},
        "properties": {"emoji_key": {"not": {"pattern": "^custom:"}}},
    },
]


async def upgrade(database: AsyncDatabase) -> None:
    """Widen the reaction validator once, rejecting unknown concurrent definitions.

    A retry after success is a no-op. Rolling the validator back is unsafe once a
    custom membership exists, because the older schema rejects its name field.
    """
    await _replace_known_validator(
        database,
        collection="message_reactions",
        previous=PREVIOUS_REACTIONS_VALIDATOR,
        expected=REACTIONS_VALIDATOR,
    )
