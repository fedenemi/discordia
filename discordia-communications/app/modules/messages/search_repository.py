"""Read MongoDB message search pages within an authorized scope and snapshot.

MongoDB owns message state and deletion fences; Servers grants remain supplied
by the application service. A read-only primary snapshot keeps fence checks and
message reads consistent without locking or rewriting any message. Literal
substring matching is residual work, bounded by both server execution time and
an operation deadline, rather than an indexed full-text search guarantee.
"""

import asyncio
import re
from typing import Any
from uuid import UUID

from pymongo import AsyncMongoClient, ReadPreference
from pymongo.asynchronous.client_session import AsyncClientSession
from pymongo.asynchronous.database import AsyncDatabase
from pymongo.errors import PyMongoError
from pymongo.read_concern import ReadConcern

from app.modules.messages.search import SearchAccessDenied, SearchUnavailable
from app.modules.messages.search_schemas import (
    MessageSearchItem,
    MessageSearchQuery,
    SearchPosition,
)

SEARCH_SORT = [("created_at", -1), ("_id", -1)]
SEARCH_PROJECTION = {
    "_id": 1,
    "server_id": 1,
    "channel_id": 1,
    "author_id": 1,
    "content": 1,
    "attachments": 1,
    "created_at": 1,
    "edited_at": 1,
    "revision": 1,
    "sequence": 1,
}


def search_filter(
    server_id: UUID,
    channel_ids: list[UUID],
    query: MessageSearchQuery,
    position: SearchPosition | None,
) -> dict[str, Any]:
    """Apply visibility and criteria before sorting, limiting, or computing metadata.

    Escaping makes regex metacharacters literal. Seek predicates use creation time
    plus the globally unique BSON UUID, since channel sequences are not comparable
    across channels. A caller-controlled cursor contains no query expressions.
    """
    predicate: dict[str, Any] = {
        "server_id": server_id,
        "channel_id": {"$in": channel_ids},
        "deleted_at": None,
    }
    if query.author_id is not None:
        predicate["author_id"] = query.author_id
    if query.q is not None:
        predicate["content"] = {"$regex": re.escape(query.q), "$options": "i"}
    if position is not None:
        predicate["$or"] = [
            {"created_at": {"$lt": position.created_at}},
            {"created_at": position.created_at, "_id": {"$lt": position.id}},
        ]
    return predicate


class MongoMessageSearchReader:
    """Own request-local sessions, bounded cursor reads, and safe MongoDB errors."""

    def __init__(self, database: AsyncDatabase[dict[str, Any]], client: AsyncMongoClient) -> None:
        self._database = database
        self._client = client

    async def search(
        self,
        server_id: UUID,
        channel_ids: list[UUID],
        query: MessageSearchQuery,
        position: SearchPosition | None,
    ) -> list[MessageSearchItem]:
        """Return a snapshot page without exposing terminally fenced resources.

        The five-second operation bound includes fence reads and transaction cleanup;
        the message cursor also has a server-side maxTimeMS. The transaction cannot
        serialize with a later Servers permission change, so the service separately
        revalidates admission before returning this page.
        """
        try:
            async with (
                asyncio.timeout(5),
                self._client.start_session() as session,
                await session.start_transaction(
                    read_concern=ReadConcern("snapshot"),
                    read_preference=ReadPreference.PRIMARY,
                ),
            ):
                channels = await self._active_channels(server_id, channel_ids, session)
                if not channels:
                    return []
                predicate = search_filter(server_id, channels, query, position)
                async with (
                    self._database.messages.find(
                        predicate,
                        SEARCH_PROJECTION,
                        session=session,
                        max_time_ms=5000,
                    )
                    .sort(SEARCH_SORT)
                    .limit(query.limit + 1) as cursor
                ):
                    rows = await cursor.to_list(length=query.limit + 1)
                return [MessageSearchItem.model_validate({**row, "id": row["_id"]}) for row in rows]
        except (PyMongoError, TimeoutError) as exc:
            raise SearchUnavailable("Message search is unavailable") from exc

    async def _active_channels(
        self,
        server_id: UUID,
        channel_ids: list[UUID],
        session: AsyncClientSession,
    ) -> list[UUID]:
        """Subtract local terminal channel fences in one query, never N+1 reads.

        Visibility is authoritative for channel existence and kind. Local fences add
        a durable denial while asynchronous cleanup is pending; a missing stream is
        valid for a channel with no messages and must not manufacture a denial.
        """
        server = await self._database.server_streams.find_one({"_id": server_id}, session=session)
        if server is not None and server.get("deleted_at") is not None:
            raise SearchAccessDenied("Access denied to server")
        async with self._database.channel_streams.find(
            {"server_id": server_id, "_id": {"$in": channel_ids}, "deleted_at": {"$type": "date"}},
            {"_id": 1},
            session=session,
            max_time_ms=5000,
        ) as cursor:
            fenced = {row["_id"] async for row in cursor}
        return [channel for channel in channel_ids if channel not in fenced]
