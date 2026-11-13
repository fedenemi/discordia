"""Read a personalized history page and all its reaction summaries in one snapshot.

The recipient identity is supplied by authenticated HTTP, never by a shared event.
A single aggregation covers every returned message ID, avoiding per-message queries.
Creation pagination and ordering retain the existing channel history contract.
Custom emoji summaries use the name stored with their memberships, never a live
Servers lookup, so deleting an emoji in Servers does not alter history.
Recovery pages use majority reads and a durable high-water boundary; they do not
include personalized summaries in shared realtime replay.
"""

from typing import Any
from uuid import UUID

from bson.int64 import Int64
from pymongo import ReadPreference
from pymongo.read_concern import ReadConcern

from app.modules.messages.exceptions import (
    ChannelStreamFencedError,
    MessageValidationError,
    ServerStreamFencedError,
)
from app.modules.messages.reaction_schemas import CUSTOM_EMOJI_KEY_PREFIX
from app.modules.messages.schemas import (
    ChannelHistoryResponse,
    HistoryMessageResult,
    MessageResult,
    SendMessageCommand,
)
from app.modules.messages.server_deletion_repository import ServerDeletionRepository


class HistoryRepository:
    """Keep terminal fences, message rows and reaction counts in the same primary snapshot."""

    def __init__(self, database, client) -> None:
        self._database = database
        self._client = client
        self._server_deletions = ServerDeletionRepository(database, client)

    async def find_send_retry(
        self, command: SendMessageCommand, session=None
    ) -> MessageResult | None:
        """Read a committed idempotency key before applying a newer policy snapshot.

        A reused key with different content or scope is never a valid retry. The
        transactional unique index still resolves concurrent first attempts.
        """
        message = await self._database.messages.find_one(
            {"author_id": command.author_id, "client_message_id": command.client_message_id},
            **({"session": session} if session is not None else {}),
        )
        if message is None:
            return None
        if message.get("attachment_ids", []) != command.attachment_ids or any(
            message[key] != getattr(command, key) for key in ("server_id", "channel_id", "content")
        ):
            raise MessageValidationError("Client message already exists with differing payload")
        if session is not None:
            await self._assert_active(command.channel_id, session)
        return MessageResult.model_validate(message)

    async def read(
        self, channel_id: UUID, user_id: UUID | None, before, limit
    ) -> ChannelHistoryResponse:
        """Read current state consistently without advancing the creation cursor.

        Missing channel streams are valid for empty channels. A later deletion or
        Servers permission change is outside this read snapshot, just as before.
        """
        async with (
            self._client.start_session() as session,
            await session.start_transaction(
                read_concern=ReadConcern("snapshot"), read_preference=ReadPreference.PRIMARY
            ),
        ):
            await self._assert_active(channel_id, session)
            query = {"channel_id": channel_id, "deleted_at": None}
            if before is not None:
                query["sequence"] = {"$lt": Int64(before)}
            docs = await (
                self._database.messages.find(query, session=session)
                .sort("sequence", -1)
                .limit(limit + 1)
                .to_list(length=limit + 1)
            )
            has_more = len(docs) > limit
            docs = list(reversed(docs[:limit]))
            summaries = await self._summaries(
                channel_id, [doc["_id"] for doc in docs], user_id, session
            )
            return ChannelHistoryResponse(
                items=[
                    HistoryMessageResult.model_validate(
                        {**doc, "reactions": summaries.get(doc["_id"], [])}
                    )
                    for doc in docs
                ],
                has_more=has_more,
                next_cursor=docs[0]["sequence"] if has_more and docs else None,
            )

    async def get_channel_messages_after(
        self,
        channel_id: UUID,
        *,
        after: int,
        through: int | None = None,
        limit: int = 100,
    ) -> list[MessageResult]:
        """Read an ordered, bounded recovery page after a client cursor.

        ``through`` freezes the upper edge at the snapshot taken after live binding.
        Without that bound, repeated pages could chase newly committed messages while
        the listener buffers the same events, making the history-to-live handoff
        unbounded and harder to deduplicate. Majority reads and ascending sequence
        order preserve the durable channel ordering contract.
        """
        stream = await self._database.channel_streams.find_one({"_id": channel_id})
        if stream is not None and stream.get("deleted_at") is not None:
            raise ChannelStreamFencedError(f"Channel stream {channel_id} is deleted or fenced")
        if stream is not None and await self._server_deletions.is_deleted(stream["server_id"]):
            raise ServerStreamFencedError(f"Server stream {stream['server_id']} is deleted")

        sequence_query: dict[str, Int64] = {"$gt": Int64(after)}
        if through is not None:
            sequence_query["$lte"] = Int64(through)
        query: dict[str, Any] = {"channel_id": channel_id, "sequence": sequence_query}

        collection = self._database.messages.with_options(
            read_preference=ReadPreference.PRIMARY,
            read_concern=ReadConcern("majority"),
        )
        cursor = collection.find(query).sort("sequence", 1).limit(limit)
        docs = await cursor.to_list(length=limit)

        return [MessageResult.model_validate(doc) for doc in docs]

    async def get_channel_recovery_high_water(self, channel_id: UUID) -> int:
        """Snapshot the durable sequence that separates history from live buffering.

        The caller binds live delivery before reading this value. Messages through the
        returned sequence come from MongoDB; newer broker events remain buffered by the
        connection manager. A missing stream has no durable messages and returns zero,
        while a deletion fence fails recovery instead of exposing removed history.
        """
        collection = self._database.channel_streams.with_options(
            read_preference=ReadPreference.PRIMARY,
            read_concern=ReadConcern("majority"),
        )
        stream = await collection.find_one({"_id": channel_id})
        if stream is None:
            return 0
        if stream.get("deleted_at") is not None:
            raise ChannelStreamFencedError(f"Channel stream {channel_id} is deleted or fenced")
        if await self._server_deletions.is_deleted(stream["server_id"]):
            raise ServerStreamFencedError(f"Server stream {stream['server_id']} is deleted")
        return int(stream["last_sequence"])

    async def _assert_active(self, channel_id, session) -> None:
        """Reject durable terminal scopes before returning either content or counts."""
        stream = await self._database.channel_streams.find_one({"_id": channel_id}, session=session)
        if stream is None:
            return
        if stream.get("deleted_at") is not None:
            raise ChannelStreamFencedError("Channel is deleted or fenced")
        server = await self._database.server_streams.find_one(
            {"_id": stream["server_id"]}, session=session
        )
        if server is not None and server.get("deleted_at") is not None:
            raise ServerStreamFencedError("Server is deleted")

    async def _summaries(self, channel_id, ids, user_id, session) -> dict:
        """Aggregate absolute counts and own presence without retaining user arrays."""
        if not ids:
            return {}
        pipeline = [
            {"$match": {"channel_id": channel_id, "message_id": {"$in": ids}}},
            {
                "$group": {
                    "_id": {"message_id": "$message_id", "emoji": "$emoji_key"},
                    "count": {"$sum": 1},
                    "mine": {"$max": {"$cond": [{"$eq": ["$user_id", user_id]}, 1, 0]}},
                    "name": {"$first": "$emoji_name"},
                }
            },
            {"$sort": {"_id.emoji": 1}},
        ]
        cursor = await self._database.message_reactions.aggregate(
            pipeline, session=session, maxTimeMS=5000
        )
        result = {}
        async for row in cursor:
            result.setdefault(row["_id"]["message_id"], []).append(
                {
                    "emoji": _summary_emoji(row["_id"]["emoji"], row.get("name")),
                    "count": row["count"],
                    "reacted_by_me": bool(row["mine"]),
                }
            )
        return result


def _summary_emoji(key: str, name: str | None) -> dict[str, str | None]:
    """Rebuild the public emoji identity from its persisted membership key.

    The ``custom:`` prefix cannot collide with a Unicode key because those are
    validated emoji sequences. The response schema revalidates both shapes.
    """
    if key.startswith(CUSTOM_EMOJI_KEY_PREFIX):
        return {"kind": "custom", "id": key.removeprefix(CUSTOM_EMOJI_KEY_PREFIX), "name": name}
    return {"kind": "unicode", "value": key}
