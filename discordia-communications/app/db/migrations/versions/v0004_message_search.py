"""Add descending server/author search indexes without changing message documents.

These compound B-tree indexes support server-scoped keyset pagination and its
optional author predicate. They do not index arbitrary case-insensitive content
substrings. Index creation is repeatable after a partially completed deployment;
an incompatible existing definition fails rather than being silently replaced.
"""

from typing import Any

from pymongo.asynchronous.database import AsyncDatabase

VERSION = "0004_message_search"
DESCRIPTION = "index server-wide message search by creation time and author"
SEARCH_INDEXES = {
    "ix_messages_server_created": [("server_id", 1), ("created_at", -1), ("_id", -1)],
    "ix_messages_server_author_created": [
        ("server_id", 1),
        ("author_id", 1),
        ("created_at", -1),
        ("_id", -1),
    ],
}


def search_indexes_match(indexes: dict[str, Any]) -> bool:
    """Require the exact nonunique, nonpartial ordering used by search queries.

    Readiness uses the same frozen definitions as this migration. Extra indexes
    remain valid; missing or differently configured search indexes do not.
    """
    return all(
        name in indexes
        and list(indexes[name]["key"]) == keys
        and not indexes[name].get("unique", False)
        and not indexes[name].get("sparse", False)
        and indexes[name].get("partialFilterExpression") is None
        and indexes[name].get("collation") is None
        and indexes[name].get("hidden", False) is False
        and indexes[name].get("expireAfterSeconds") is None
        for name, keys in SEARCH_INDEXES.items()
    )


async def upgrade(database: AsyncDatabase) -> None:
    """Create missing indexes and reject conflicting definitions without rewriting rows."""
    collection = database["messages"]
    existing = await collection.index_information()
    for name, keys in SEARCH_INDEXES.items():
        if name not in existing:
            await collection.create_index(keys, name=name)
    if not search_indexes_match(await collection.index_information()):
        raise RuntimeError("Message search indexes have incompatible definitions")
