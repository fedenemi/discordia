"""Index received private-message metadata without changing its validator or retention."""

from app.db.migrations.versions.v0001_message_storage import (
    _assert_collection_definition,
    _collection_options,
)
from app.db.migrations.versions.v0009_direct_messages import MESSAGES_VALIDATOR

VERSION = "0013_notification_history"
DESCRIPTION = "index bounded recipient-scoped recent private activity"
INDEX = {
    "keys": [("recipient_id", 1), ("created_at", -1), ("_id", -1)],
    "name": "ix_direct_recipient_activity",
    "unique": False,
}


async def upgrade(database) -> None:
    """Add only the read index under the migration identity.

    Ordered history must already provide the strict private collection. Never let
    index creation silently replace a missing collection with an unvalidated one.
    Existing documents, immutable anchors and runtime privileges are unchanged.
    """
    options = await _collection_options(database, "direct_messages")
    if options is None:
        raise ValueError("direct_messages must exist before its activity index")
    _assert_collection_definition("direct_messages", options, MESSAGES_VALIDATOR)
    await database.direct_messages.create_index(
        INDEX["keys"], name=INDEX["name"], unique=INDEX["unique"]
    )
