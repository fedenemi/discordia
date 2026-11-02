"""MongoDB persistence repository for channel text messages and streams."""

import asyncio
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

from bson.int64 import Int64
from pymongo import AsyncMongoClient, ReadPreference, ReturnDocument
from pymongo.asynchronous.client_session import AsyncClientSession
from pymongo.asynchronous.database import AsyncDatabase
from pymongo.errors import DuplicateKeyError, OperationFailure
from pymongo.read_concern import ReadConcern
from pymongo.write_concern import WriteConcern

from app.modules.messages.documents import (
    ChannelHistoryDeletedPayload,
    ChannelStreamDocument,
    MessageCreatedPayload,
    MessageDocument,
    MessageOutboxDocument,
    ModeratorMessageDeletedPayload,
    ServerStreamDocument,
)
from app.modules.messages.exceptions import (
    ChannelDeletionContractError,
    ChannelStreamFencedError,
    MessageDeleteUnavailableError,
    MessageEditUnavailableError,
    MessageNotFoundError,
    MessageValidationError,
    SequenceAllocationError,
    ServerStreamFencedError,
)
from app.modules.messages.metrics import ConcurrentMetricDay
from app.modules.messages.schemas import (
    ChannelHistoryResponse,
    DeleteMessageCommand,
    EditMessageCommand,
    MessageResult,
    SendMessageCommand,
)
from app.modules.messages.server_deletion_repository import ServerDeletionRepository
from app.modules.messages.server_metrics import (
    stage_activity,
    stage_message_metrics,
)

MAX_TRANSACTION_ATTEMPTS = 5
RETRY_BACKOFF_SECONDS = 0.05


class MessageRepository:
    """Own ordered channel streams, current messages, and their durable outbox rows."""

    def __init__(
        self,
        database: AsyncDatabase[dict[str, Any]],
        client: AsyncMongoClient[dict[str, Any]] | None = None,
    ) -> None:
        self._database = database
        self._client = client or database.client
        self._server_deletions = ServerDeletionRepository(database, self._client)

    async def save_message(self, command: SendMessageCommand) -> MessageResult:
        """Commit one idempotent message and event with bounded conflict retries."""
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
            except (SequenceAllocationError, ConcurrentMetricDay, OperationFailure) as exc:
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

    async def get_delete_target(self, channel_id: UUID, message_id: UUID) -> tuple[UUID, UUID]:
        """Read only ownership and server scope for a current authorization decision."""
        collection = self._database.messages.with_options(
            read_preference=ReadPreference.PRIMARY,
            read_concern=ReadConcern("majority"),
        )
        message = await collection.find_one(
            {"_id": message_id, "channel_id": channel_id},
            projection={"author_id": 1, "server_id": 1},
        )
        if message is None:
            raise MessageNotFoundError("Message not found")
        return message["author_id"], message["server_id"]

    async def delete_message(self, command: DeleteMessageCommand) -> MessageResult:
        """Commit one redaction or return its existing tombstone for a safe retry.

        Every attempt writes the channel stream in the same transaction as the
        message update. This conflicts with a concurrent channel-deletion fence,
        preventing a deletion from committing against a stale active-stream view.
        """
        for attempt in range(1, MAX_TRANSACTION_ATTEMPTS + 1):
            try:
                return await self._execute_delete_transaction(command)
            except OperationFailure as exc:
                if not exc.has_error_label("TransientTransactionError"):
                    raise
                if attempt >= MAX_TRANSACTION_ATTEMPTS:
                    raise MessageDeleteUnavailableError(
                        "Message delete could not commit after concurrent writes"
                    ) from exc
                await asyncio.sleep(RETRY_BACKOFF_SECONDS * attempt)
        raise MessageDeleteUnavailableError("Message delete could not commit")

    async def _execute_delete_transaction(self, command: DeleteMessageCommand) -> MessageResult:
        """Commit redaction, optional audit event, and activity in one transaction.

        Advancing/restoring the stream time forces conflict with deletion without
        changing creation order. Only a newly committed foreign-message deletion
        creates an audit fact. Replays retain its timestamp, actor, stable event ID,
        target author, outbox intent, tombstone, and revision.
        """
        async with (
            self._client.start_session() as session,
            await session.start_transaction(
                read_concern=ReadConcern("snapshot"),
                write_concern=WriteConcern("majority"),
                read_preference=ReadPreference.PRIMARY,
                max_commit_time_ms=3000,
            ),
        ):
            original_timestamp, server_id = await self._advance_mutation_stream_guard(
                session, command.channel_id
            )
            now = datetime.now(UTC)
            await self._touch_server_stream(session, server_id, now)

            scope = {
                "_id": command.message_id,
                "channel_id": command.channel_id,
                "server_id": server_id,
            }
            current = await self._database.messages.find_one(scope, session=session)
            if current is None:
                raise MessageNotFoundError("Message not found")

            message = current
            if current.get("deleted_at") is None:
                is_moderator_deletion = current["author_id"] != command.requester_id
                moderation_event_id = uuid4() if is_moderator_deletion else None
                deletion_fields: dict[str, object] = {
                    "content": None,
                    "deleted_at": now,
                }
                if moderation_event_id is not None:
                    deletion_fields.update(
                        deleted_by_user_id=command.requester_id,
                        moderation_event_id=moderation_event_id,
                    )
                message = await self._database.messages.find_one_and_update(
                    {**scope, "deleted_at": None},
                    {"$set": deletion_fields, "$inc": {"revision": 1}},
                    return_document=ReturnDocument.AFTER,
                    session=session,
                )
                if message is None:
                    raise MessageDeleteUnavailableError("Message delete lost its active state")
                if moderation_event_id is not None:
                    outbox = self._build_moderator_deletion_outbox_document(
                        moderation_event_id=moderation_event_id,
                        message=message,
                        actor_user_id=command.requester_id,
                        deleted_at=now,
                    )
                    await self._database.message_outbox.insert_one(outbox, session=session)
            await stage_activity(self._database, session, server_id, command.requester_id, now)
            await self._database.channel_streams.update_one(
                {"_id": command.channel_id, "deleted_at": None},
                {"$set": {"last_message_at": original_timestamp}},
                session=session,
            )
        return MessageResult.model_validate(message)

    @staticmethod
    def _build_moderator_deletion_outbox_document(
        *,
        moderation_event_id: UUID,
        message: MessageDocument,
        actor_user_id: UUID,
        deleted_at: datetime,
    ) -> MessageOutboxDocument:
        """Build the one stable, content-free audit fact for a foreign deletion.

        The outbox identifier is also retained on the tombstone. Broker retries can
        therefore deliver at least once without inventing a second logical action,
        while the Servers consumer deduplicates this exact identifier.
        """
        payload: ModeratorMessageDeletedPayload = {
            "server_id": message["server_id"],
            "channel_id": message["channel_id"],
            "message_id": message["_id"],
            "actor_user_id": actor_user_id,
            "target_user_id": message["author_id"],
            "deleted_at": deleted_at,
        }
        return {
            "_id": moderation_event_id,
            "server_id": message["server_id"],
            "channel_id": message["channel_id"],
            "event_type": "communications.message_deleted_by_moderator.v1",
            "payload": payload,
            "created_at": deleted_at,
            "status": "pending",
            "available_at": deleted_at,
            "lease_id": None,
            "attempt_count": 0,
            "published_at": None,
            "failed_at": None,
            "last_error_code": None,
            "purge_after": None,
        }

    async def edit_message(self, command: EditMessageCommand) -> MessageResult:
        """Commit an edit before a channel fence or reject it after the fence.

        Both operations write the channel stream. A transaction therefore cannot
        commit an edit based on a stale pre-fence read: a concurrent fence causes
        a write conflict and the edit retries against current state. Only a
        committed result may be acknowledged and distributed to subscribers.
        """
        for attempt in range(1, MAX_TRANSACTION_ATTEMPTS + 1):
            try:
                return await self._execute_edit_transaction(command)
            except OperationFailure as exc:
                if not exc.has_error_label("TransientTransactionError"):
                    raise
                if attempt >= MAX_TRANSACTION_ATTEMPTS:
                    raise MessageEditUnavailableError(
                        "Message edit could not commit after concurrent writes"
                    ) from exc
                await asyncio.sleep(RETRY_BACKOFF_SECONDS * attempt)

        raise MessageEditUnavailableError("Message edit could not commit")

    async def _execute_edit_transaction(self, command: EditMessageCommand) -> MessageResult:
        """Write a real stream change and the author-scoped message change together.

        Temporarily changing ``last_message_at`` acquires the stream's write lock.
        Restore its original value before commit so edits cannot shift timestamps
        of later messages. A same-value update may not conflict with a fence.
        """
        async with (
            self._client.start_session() as session,
            await session.start_transaction(
                read_concern=ReadConcern("snapshot"),
                write_concern=WriteConcern("majority"),
                read_preference=ReadPreference.PRIMARY,
                max_commit_time_ms=3000,
            ),
        ):
            original_timestamp, server_id = await self._advance_mutation_stream_guard(
                session, command.channel_id
            )
            now = datetime.now(UTC)
            await self._touch_server_stream(session, server_id, now)
            updated = await self._database.messages.find_one_and_update(
                {
                    "_id": command.message_id,
                    "channel_id": command.channel_id,
                    "author_id": command.author_id,
                    "deleted_at": None,
                },
                {
                    "$set": {"content": command.content},
                    "$currentDate": {"edited_at": True},
                    "$inc": {"revision": 1},
                },
                return_document=ReturnDocument.AFTER,
                session=session,
            )
            if updated is None:
                raise MessageNotFoundError("Message not found")
            await stage_activity(self._database, session, server_id, command.author_id, now)
            await self._database.channel_streams.update_one(
                {"_id": command.channel_id, "deleted_at": None},
                {"$set": {"last_message_at": original_timestamp}},
                session=session,
            )
        return MessageResult.model_validate(updated)

    async def _advance_mutation_stream_guard(
        self, session: AsyncClientSession, channel_id: UUID
    ) -> tuple[datetime | None, UUID]:
        """Acquire the stream's real write conflict against the deletion fence.

        A same-value update could be optimized away, so advance the existing
        timestamp by at least one stored millisecond. The caller restores the
        timestamp before committing; a failed edit or delete rolls back this write.
        """
        stream = await self._database.channel_streams.find_one(
            {"_id": channel_id, "deleted_at": None}, session=session
        )
        if stream is None:
            raise ChannelStreamFencedError(f"Channel stream {channel_id} is deleted or fenced")
        last_message_at = stream.get("last_message_at")
        activity_at = datetime.now(UTC)
        if last_message_at is not None:
            activity_at = max(activity_at, last_message_at + timedelta(milliseconds=1))
        guard = await self._database.channel_streams.update_one(
            {"_id": channel_id, "deleted_at": None},
            {"$set": {"last_message_at": activity_at}},
            session=session,
        )
        if guard.modified_count != 1:
            raise ChannelStreamFencedError(f"Channel stream {channel_id} is deleted or fenced")
        return last_message_at, stream["server_id"]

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
        if stream is not None and await self.server_is_deleted(stream["server_id"]):
            raise ServerStreamFencedError(f"Server stream {stream['server_id']} is deleted")

        query: dict[str, Any] = {"channel_id": channel_id, "deleted_at": None}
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
        if stream is not None and await self.server_is_deleted(stream["server_id"]):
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
        if await self.server_is_deleted(stream["server_id"]):
            raise ServerStreamFencedError(f"Server stream {stream['server_id']} is deleted")
        return int(stream["last_sequence"])

    async def server_is_deleted(self, server_id: UUID) -> bool:
        """Return whether the terminal server fence has been committed."""
        return await self._server_deletions.is_deleted(server_id)

    async def has_committed_channel_sequence(
        self,
        server_id: UUID,
        channel_id: UUID,
        sequence: int,
    ) -> bool:
        """Confirm one exact message under a primary MongoDB snapshot transaction.

        The stream check proves that this channel belongs to the requested server and
        has no deletion fence; the second lookup requires the actual message row for
        that server, channel, and Int64 sequence. A stream high-water value cannot
        substitute for a message because deletions, gaps, or incomplete history must
        never advance Notifications' read progress by themselves. Both reads use one
        snapshot so a concurrent send or fence cannot mix different database states.
        A positive result describes only the transaction snapshot. It is not a lease
        against a deletion fence committed afterward, and the message projection reads
        only its identifier so message content never crosses this internal contract.
        """
        async with (
            self._client.start_session() as session,
            await session.start_transaction(
                read_concern=ReadConcern("snapshot"),
                write_concern=WriteConcern("majority"),
                read_preference=ReadPreference.PRIMARY,
                max_commit_time_ms=3000,
            ),
        ):
            if await self._server_deletions.is_deleted(server_id, session=session):
                return False
            stream = await self._database.channel_streams.find_one(
                {
                    "_id": channel_id,
                    "server_id": server_id,
                    "deleted_at": None,
                },
                projection={"_id": 1},
                session=session,
            )
            if stream is None:
                return False
            message = await self._database.messages.find_one(
                {
                    "server_id": server_id,
                    "channel_id": channel_id,
                    "sequence": Int64(sequence),
                },
                projection={"_id": 1},
                session=session,
            )
            return message is not None

    async def _execute_send_transaction(self, command: SendMessageCommand) -> MessageResult:
        """Commit the message, outbox, send totals and author activity atomically.

        Retries roll back all facts; client-ID replays change none. Channel purges
        retain counts, while terminal server purge removes only scoped facts.
        """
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
            await self._touch_server_stream(session, command.server_id, now)
            sequence, message_time = await self._allocate_channel_sequence(session, command, now)

            message_doc = self._build_message_document(message_id, command, sequence, message_time)
            await self._database.messages.insert_one(message_doc, session=session)

            outbox_doc = self._build_outbox_document(message_id, command, sequence, message_time)
            await self._database.message_outbox.insert_one(outbox_doc, session=session)
            await stage_message_metrics(self._database, session, command, message_time, now)

        return MessageResult.model_validate(message_doc)

    async def _touch_server_stream(
        self,
        session: AsyncClientSession,
        server_id: UUID,
        now: datetime,
    ) -> ServerStreamDocument:
        """Write the server guard so a concurrent terminal fence forces a retry."""
        return await self._server_deletions.touch(session, server_id, now)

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
            "revision": 0,
            "edited_at": None,
            "deleted_at": None,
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

    async def fence_channel_stream(
        self,
        channel_id: UUID,
        server_id: UUID,
        deletion_event_id: UUID,
    ) -> ChannelStreamDocument:
        """Fence one channel while serializing it with terminal server deletion."""
        for attempt in range(1, MAX_TRANSACTION_ATTEMPTS + 1):
            try:
                return await self._fence_channel_stream_transaction(
                    channel_id, server_id, deletion_event_id
                )
            except (DuplicateKeyError, OperationFailure) as exc:
                if isinstance(exc, DuplicateKeyError):
                    transient = True
                else:
                    transient = exc.has_error_label("TransientTransactionError")
                if not transient:
                    raise
                if attempt >= MAX_TRANSACTION_ATTEMPTS:
                    raise
                await asyncio.sleep(RETRY_BACKOFF_SECONDS * attempt)

        raise RuntimeError(
            f"Failed to fence channel {channel_id} after {MAX_TRANSACTION_ATTEMPTS} attempts"
        )

    async def _fence_channel_stream_transaction(
        self,
        channel_id: UUID,
        server_id: UUID,
        deletion_event_id: UUID,
    ) -> ChannelStreamDocument:
        now = datetime.now(UTC)
        async with (
            self._client.start_session() as session,
            await session.start_transaction(
                read_concern=ReadConcern("snapshot"),
                write_concern=WriteConcern("majority"),
                read_preference=ReadPreference.PRIMARY,
                max_commit_time_ms=3000,
            ),
        ):
            await self._touch_server_stream(session, server_id, now)
            stream = await self._database.channel_streams.find_one(
                {"_id": channel_id}, session=session
            )
            if stream is None:
                tombstone = self._new_channel_tombstone(
                    channel_id, server_id, deletion_event_id, now
                )
                await self._database.channel_streams.insert_one(tombstone, session=session)
                return tombstone
            self._validate_channel_fence(stream, channel_id, server_id, deletion_event_id)
            if stream.get("deleted_at") is not None:
                return stream
            updated = await self._database.channel_streams.find_one_and_update(
                {"_id": channel_id, "server_id": server_id, "deleted_at": None},
                {"$set": {"deleted_at": now, "deletion_event_id": deletion_event_id}},
                return_document=ReturnDocument.AFTER,
                session=session,
            )
            if updated is None:
                raise RuntimeError("channel stream fence lost its active predicate")
            return updated

    @staticmethod
    def _new_channel_tombstone(
        channel_id: UUID,
        server_id: UUID,
        deletion_event_id: UUID,
        now: datetime,
    ) -> ChannelStreamDocument:
        return {
            "_id": channel_id,
            "server_id": server_id,
            "last_sequence": Int64(0),
            "last_message_at": None,
            "created_at": now,
            "deleted_at": now,
            "deletion_event_id": deletion_event_id,
            "history_purged_at": None,
            "purge_event_id": None,
        }

    @staticmethod
    def _validate_channel_fence(
        stream: ChannelStreamDocument,
        channel_id: UUID,
        server_id: UUID,
        deletion_event_id: UUID,
    ) -> None:
        if stream["server_id"] != server_id:
            raise ChannelDeletionContractError(
                f"Channel {channel_id} belongs to server {stream['server_id']}, not {server_id}"
            )
        if stream.get("deleted_at") is not None and (
            stream.get("deletion_event_id") != deletion_event_id
        ):
            raise ChannelDeletionContractError(f"Channel {channel_id} has another deletion event")

    async def fence_server_stream(
        self,
        server_id: UUID,
        deletion_event_id: UUID,
    ) -> ServerStreamDocument:
        """Commit one terminal server fence or return its idempotent replay."""
        return await self._server_deletions.fence(server_id, deletion_event_id)

    async def purge_server_messages_batch(self, server_id: UUID, batch_size: int = 500) -> int:
        """Delete one bounded batch of message history owned by a server."""
        return await self._server_deletions.purge_messages_batch(server_id, batch_size)

    async def purge_server_outbox_batch(self, server_id: UUID, batch_size: int = 500) -> int:
        """Delete obsolete server events without deleting the terminal acknowledgement."""
        return await self._server_deletions.purge_outbox_batch(server_id, batch_size)

    async def purge_server_channel_streams_batch(
        self, server_id: UUID, batch_size: int = 500
    ) -> int:
        """Delete one bounded batch of channel projections owned by a server."""
        return await self._server_deletions.purge_channel_streams_batch(server_id, batch_size)

    async def finalize_server_purge(
        self,
        server_id: UUID,
        deletion_event_id: UUID,
        candidate_purge_event_id: UUID,
    ) -> tuple[ServerStreamDocument, MessageOutboxDocument]:
        """Atomically record purge completion and its durable owner acknowledgement."""
        return await self._server_deletions.finalize(
            server_id, deletion_event_id, candidate_purge_event_id
        )

    async def purge_channel_messages_batch(
        self,
        channel_id: UUID,
        server_id: UUID,
        batch_size: int = 500,
    ) -> int:
        """Purge up to batch_size messages belonging to the channel and server.

        Returns the number of deleted documents (0 when empty).
        """
        cursor = self._database.messages.find(
            {"channel_id": channel_id, "server_id": server_id},
            projection={"_id": 1},
        ).limit(batch_size)
        docs = await cursor.to_list(length=batch_size)
        if not docs:
            return 0
        ids = [doc["_id"] for doc in docs]
        res = await self._database.messages.delete_many(
            {
                "_id": {"$in": ids},
                "channel_id": channel_id,
                "server_id": server_id,
            }
        )
        return res.deleted_count

    async def purge_channel_outbox_batch(
        self,
        channel_id: UUID,
        server_id: UUID,
        batch_size: int = 500,
    ) -> int:
        """Purge up to batch_size message_created outbox events for the channel and server.

        Returns the number of deleted documents (0 when empty).
        """
        cursor = self._database.message_outbox.find(
            {
                "channel_id": channel_id,
                "server_id": server_id,
                "event_type": "communications.message_created.v1",
            },
            projection={"_id": 1},
        ).limit(batch_size)
        docs = await cursor.to_list(length=batch_size)
        if not docs:
            return 0
        ids = [doc["_id"] for doc in docs]
        res = await self._database.message_outbox.delete_many(
            {
                "_id": {"$in": ids},
                "channel_id": channel_id,
                "server_id": server_id,
                "event_type": "communications.message_created.v1",
            }
        )
        return res.deleted_count

    async def finalize_channel_purge(
        self,
        channel_id: UUID,
        server_id: UUID,
        deletion_event_id: UUID,
        candidate_purge_event_id: UUID,
    ) -> tuple[ChannelStreamDocument, MessageOutboxDocument]:
        """Atomically transition the fenced stream to purged and record outbox acknowledgement.

        Ensures message and outbox collections are completely purged before transitioning.
        Idempotent: repeating after completion returns existing tombstone and rearms outbox
        if needed.
        """
        for attempt in range(1, MAX_TRANSACTION_ATTEMPTS + 1):
            try:
                async with (
                    self._client.start_session() as session,
                    await session.start_transaction(
                        read_concern=ReadConcern("snapshot"),
                        write_concern=WriteConcern("majority"),
                        read_preference=ReadPreference.PRIMARY,
                        max_commit_time_ms=3000,
                    ),
                ):
                    stream = await self._database.channel_streams.find_one(
                        {"_id": channel_id},
                        session=session,
                    )
                    if stream is None:
                        raise ChannelDeletionContractError(
                            f"Channel stream {channel_id} not found during purge finalization"
                        )
                    if stream["server_id"] != server_id:
                        raise ChannelDeletionContractError(
                            f"Channel {channel_id} belongs to server "
                            f"{stream['server_id']}, not {server_id}"
                        )
                    if (
                        stream.get("deleted_at") is None
                        or stream.get("deletion_event_id") != deletion_event_id
                    ):
                        raise ChannelDeletionContractError(
                            f"Channel stream {channel_id} fence does not match "
                            f"deletion event {deletion_event_id}"
                        )

                    remaining_msgs = await self._database.messages.count_documents(
                        {"channel_id": channel_id, "server_id": server_id},
                        session=session,
                        limit=1,
                    )
                    if remaining_msgs > 0:
                        raise RuntimeError(
                            f"Channel {channel_id} still has remaining messages to purge"
                        )

                    remaining_outbox = await self._database.message_outbox.count_documents(
                        {
                            "channel_id": channel_id,
                            "server_id": server_id,
                            "event_type": "communications.message_created.v1",
                        },
                        session=session,
                        limit=1,
                    )
                    if remaining_outbox > 0:
                        raise RuntimeError(
                            f"Channel {channel_id} still has remaining outbox events to purge"
                        )

                    now = datetime.now(UTC)
                    if (
                        stream.get("history_purged_at") is not None
                        and stream.get("purge_event_id") is not None
                    ):
                        outbox_doc = await self._rearm_or_reconstruct_outbox_in_session(
                            session=session,
                            channel_id=channel_id,
                            server_id=server_id,
                            deletion_event_id=deletion_event_id,
                            purge_event_id=stream["purge_event_id"],
                            purged_at=stream["history_purged_at"],
                        )
                        return stream, outbox_doc

                    purge_event_id = candidate_purge_event_id
                    await self._database.channel_streams.update_one(
                        {"_id": channel_id, "history_purged_at": None},
                        {
                            "$set": {
                                "history_purged_at": now,
                                "purge_event_id": purge_event_id,
                            }
                        },
                        session=session,
                    )
                    outbox_doc = self._build_history_deleted_outbox_document(
                        purge_event_id=purge_event_id,
                        channel_id=channel_id,
                        server_id=server_id,
                        deletion_event_id=deletion_event_id,
                        purged_at=now,
                    )
                    await self._database.message_outbox.insert_one(outbox_doc, session=session)
                    stream["history_purged_at"] = now
                    stream["purge_event_id"] = purge_event_id
                    return stream, outbox_doc
            except OperationFailure as exc:
                if not exc.has_error_label("TransientTransactionError"):
                    raise
                if attempt >= MAX_TRANSACTION_ATTEMPTS:
                    raise
                await asyncio.sleep(RETRY_BACKOFF_SECONDS * attempt)

        raise RuntimeError(
            f"Failed to finalize purge for channel {channel_id} "
            f"after {MAX_TRANSACTION_ATTEMPTS} attempts"
        )

    async def _rearm_or_reconstruct_outbox_in_session(
        self,
        session: AsyncClientSession,
        channel_id: UUID,
        server_id: UUID,
        deletion_event_id: UUID,
        purge_event_id: UUID,
        purged_at: datetime,
    ) -> MessageOutboxDocument:
        """Rearm published/failed outbox acknowledgement or reconstruct if TTL expired."""
        now = datetime.now(UTC)
        outbox_doc = await self._database.message_outbox.find_one(
            {"_id": purge_event_id},
            session=session,
        )
        if outbox_doc is not None:
            if outbox_doc["status"] == "pending":
                return outbox_doc

            await self._database.message_outbox.update_one(
                {"_id": purge_event_id},
                {
                    "$set": {
                        "status": "pending",
                        "available_at": now,
                        "lease_id": None,
                        "published_at": None,
                        "failed_at": None,
                        "purge_after": None,
                        "last_error_code": None,
                    }
                },
                session=session,
            )
            outbox_doc["status"] = "pending"
            outbox_doc["available_at"] = now
            outbox_doc["lease_id"] = None
            outbox_doc["published_at"] = None
            outbox_doc["failed_at"] = None
            outbox_doc["purge_after"] = None
            outbox_doc["last_error_code"] = None
            return outbox_doc

        reconstructed = self._build_history_deleted_outbox_document(
            purge_event_id=purge_event_id,
            channel_id=channel_id,
            server_id=server_id,
            deletion_event_id=deletion_event_id,
            purged_at=purged_at,
        )
        await self._database.message_outbox.insert_one(reconstructed, session=session)
        return reconstructed

    @staticmethod
    def _build_history_deleted_outbox_document(
        purge_event_id: UUID,
        channel_id: UUID,
        server_id: UUID,
        deletion_event_id: UUID,
        purged_at: datetime,
    ) -> MessageOutboxDocument:
        payload: ChannelHistoryDeletedPayload = {
            "server_id": server_id,
            "channel_id": channel_id,
            "deletion_event_id": deletion_event_id,
            "purged_at": purged_at,
        }
        return {
            "_id": purge_event_id,
            "server_id": server_id,
            "channel_id": channel_id,
            "event_type": "communications.channel_history_deleted.v1",
            "payload": payload,
            "created_at": purged_at,
            "status": "pending",
            "available_at": datetime.now(UTC),
            "lease_id": None,
            "attempt_count": 0,
            "published_at": None,
            "failed_at": None,
            "last_error_code": None,
            "purge_after": None,
        }
