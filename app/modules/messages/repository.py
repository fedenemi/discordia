"""MongoDB persistence repository for channel text messages and streams."""

import asyncio
from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

from bson.int64 import Int64
from pymongo import AsyncMongoClient, ReadPreference
from pymongo.asynchronous.client_session import AsyncClientSession
from pymongo.asynchronous.database import AsyncDatabase
from pymongo.errors import DuplicateKeyError, OperationFailure
from pymongo.read_concern import ReadConcern
from pymongo.write_concern import WriteConcern

from app.modules.messages.documents import (
    ChannelStreamDocument,
    MessageCreatedPayload,
    MessageDocument,
    MessageOutboxDocument,
)
from app.modules.messages.exceptions import (
    ChannelStreamFencedError,
    MessageValidationError,
    SequenceAllocationError,
)
from app.modules.messages.schemas import (
    ChannelHistoryResponse,
    MessageResult,
    SendMessageCommand,
)

MAX_TRANSACTION_ATTEMPTS = 5
RETRY_BACKOFF_SECONDS = 0.05


class MessageRepository:
    """Own ordered channel streams, immutable messages, and their durable outbox rows.

    A send transaction increments the channel-local sequence and commits the message
    plus notification event together under majority write concern. Reads use the
    primary with majority concern so acknowledgement, reconnect recovery, and deletion
    fences observe one durable ordering authority: MongoDB.
    """

    def __init__(
        self,
        database: AsyncDatabase[dict[str, Any]],
        client: AsyncMongoClient[dict[str, Any]] | None = None,
    ) -> None:
        self._database = database
        self._client = client or database.client

    async def save_message(self, command: SendMessageCommand) -> MessageResult:
        """Commit one idempotent message and event with bounded conflict retries.

        ``(author_id, client_message_id)`` selects the same persisted result after a
        client retry, but a reused identifier with different content or destination is
        rejected. Only MongoDB-labelled transient transaction failures and sequence
        conflicts retry; unrelated database failures remain visible to the caller.
        """
        for attempt in range(1, MAX_TRANSACTION_ATTEMPTS + 1):
            try:
                return await self._execute_send_transaction(command)
            except DuplicateKeyError as exc:
                # Idempotent response: return existing message if client_message_id collided.
                existing = await self._database.messages.find_one(
                    {
                        "author_id": command.author_id,
                        "client_message_id": command.client_message_id,
                    }
                )
                if existing is not None:
                    if (
                        existing["server_id"] != command.server_id
                        or existing["channel_id"] != command.channel_id
                        or existing["content"] != command.content
                    ):
                        raise MessageValidationError(
                            f"Client message {command.client_message_id} "
                            "already exists with differing payload"
                        ) from exc
                    return MessageResult.model_validate(existing)
                raise
            except (SequenceAllocationError, OperationFailure) as exc:
                # Handle write conflict / transient transaction errors with bounded retries.
                if isinstance(exc, OperationFailure) and not exc.has_error_label(
                    "TransientTransactionError"
                ):
                    raise

                if attempt >= MAX_TRANSACTION_ATTEMPTS:
                    raise SequenceAllocationError(
                        f"Failed to allocate sequence for channel {command.channel_id} "
                        f"after {attempt} attempts"
                    ) from exc

                await asyncio.sleep(RETRY_BACKOFF_SECONDS * attempt)

        raise SequenceAllocationError(
            f"Failed to allocate sequence for channel {command.channel_id}"
        )

    async def get_channel_history(
        self,
        channel_id: UUID,
        *,
        before: int | None = None,
        limit: int = 50,
    ) -> ChannelHistoryResponse:
        """Retrieve chronological channel messages from database."""
        stream = await self._database.channel_streams.find_one({"_id": channel_id})
        if stream is not None and stream.get("deleted_at") is not None:
            raise ChannelStreamFencedError(f"Channel stream {channel_id} is deleted or fenced")

        query: dict[str, Any] = {"channel_id": channel_id}
        if before is not None:
            query["sequence"] = {"$lt": Int64(before)}

        collection = self._database.messages.with_options(
            read_preference=ReadPreference.PRIMARY,
            read_concern=ReadConcern("majority"),
        )
        cursor = collection.find(query).sort("sequence", -1).limit(limit + 1)
        docs = await cursor.to_list(length=limit + 1)

        has_more = len(docs) > limit
        if has_more:
            docs = docs[:limit]

        docs.reverse()
        next_cursor = docs[0]["sequence"] if has_more and docs else None

        return ChannelHistoryResponse(
            items=[MessageResult.model_validate(doc) for doc in docs],
            has_more=has_more,
            next_cursor=next_cursor,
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
        return int(stream["last_sequence"])

    async def _execute_send_transaction(self, command: SendMessageCommand) -> MessageResult:
        now = datetime.now(UTC)
        message_id = uuid4()

        async with (
            self._client.start_session() as session,
            await session.start_transaction(
                read_concern=ReadConcern("snapshot"),
                write_concern=WriteConcern("majority"),
                read_preference=ReadPreference.PRIMARY,
                max_commit_time_ms=3000,
            ),
        ):
            sequence, message_time = await self._allocate_channel_sequence(session, command, now)

            message_doc = self._build_message_document(message_id, command, sequence, message_time)
            await self._database.messages.insert_one(message_doc, session=session)

            outbox_doc = self._build_outbox_document(message_id, command, sequence, message_time)
            await self._database.message_outbox.insert_one(outbox_doc, session=session)

        return MessageResult.model_validate(message_doc)

    async def _allocate_channel_sequence(
        self,
        session: AsyncClientSession,
        command: SendMessageCommand,
        now: datetime,
    ) -> tuple[Int64, datetime]:
        stream = await self._database.channel_streams.find_one(
            {"_id": command.channel_id}, session=session
        )

        if stream is None:
            seq = await self._bootstrap_channel_stream(session, command, now)
            return seq, now

        if stream.get("deleted_at") is not None:
            raise ChannelStreamFencedError(
                f"Channel stream {command.channel_id} is deleted or fenced"
            )

        if stream.get("server_id") != command.server_id:
            raise MessageValidationError(
                f"Channel {command.channel_id} does not belong to server {command.server_id}"
            )

        last_message_at = stream.get("last_message_at")
        message_time = max(now, last_message_at) if last_message_at is not None else now
        next_sequence = Int64(stream["last_sequence"] + 1)
        updated = await self._database.channel_streams.update_one(
            {
                "_id": command.channel_id,
                "server_id": command.server_id,
                "deleted_at": None,
                "last_sequence": stream["last_sequence"],
            },
            {
                "$set": {
                    "last_sequence": next_sequence,
                    "last_message_at": message_time,
                }
            },
            session=session,
        )
        if updated.modified_count != 1:
            raise SequenceAllocationError(
                f"Sequence allocation conflict on channel {command.channel_id}"
            )

        return next_sequence, message_time

    async def _bootstrap_channel_stream(
        self,
        session: AsyncClientSession,
        command: SendMessageCommand,
        now: datetime,
    ) -> Int64:
        initial_sequence = Int64(1)
        new_stream: ChannelStreamDocument = {
            "_id": command.channel_id,
            "server_id": command.server_id,
            "last_sequence": initial_sequence,
            "last_message_at": now,
            "created_at": now,
            "deleted_at": None,
            "deletion_event_id": None,
            "history_purged_at": None,
            "purge_event_id": None,
        }
        try:
            await self._database.channel_streams.insert_one(new_stream, session=session)
        except DuplicateKeyError as exc:
            raise SequenceAllocationError(
                f"Concurrent stream bootstrap on channel {command.channel_id}"
            ) from exc

        return initial_sequence

    @staticmethod
    def _build_message_document(
        message_id: UUID,
        command: SendMessageCommand,
        sequence: Int64,
        now: datetime,
    ) -> MessageDocument:
        return {
            "_id": message_id,
            "server_id": command.server_id,
            "channel_id": command.channel_id,
            "author_id": command.author_id,
            "client_message_id": command.client_message_id,
            "sequence": sequence,
            "content": command.content,
            "created_at": now,
        }

    @staticmethod
    def _build_outbox_document(
        message_id: UUID,
        command: SendMessageCommand,
        sequence: Int64,
        now: datetime,
    ) -> MessageOutboxDocument:
        payload: MessageCreatedPayload = {
            "server_id": command.server_id,
            "channel_id": command.channel_id,
            "message_id": message_id,
            "author_id": command.author_id,
            "sequence": sequence,
            "created_at": now,
        }
        return {
            "_id": uuid4(),
            "server_id": command.server_id,
            "channel_id": command.channel_id,
            "event_type": "communications.message_created.v1",
            "payload": payload,
            "created_at": now,
            "status": "pending",
            "available_at": now,
            "lease_id": None,
            "attempt_count": 0,
            "published_at": None,
            "failed_at": None,
            "last_error_code": None,
            "purge_after": None,
        }
