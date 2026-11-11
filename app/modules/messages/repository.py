"""MongoDB persistence repository for channel text messages and streams."""

import asyncio
from datetime import UTC, datetime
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
    MessageMentionsCreatedPayload,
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
)
from app.modules.messages.history_repository import HistoryRepository
from app.modules.messages.mentions import MentionRecipient, intersect_mentions
from app.modules.messages.metrics import ConcurrentMetricDay
from app.modules.messages.schemas import (
    ChannelHistoryResponse,
    DeleteMessageCommand,
    EditMessageCommand,
    MessageReportTargetDecisionResponse,
    MessageResult,
    SendMessageCommand,
)
from app.modules.messages.server_deletion_repository import ServerDeletionRepository
from app.modules.messages.server_metrics import (
    stage_activity,
    stage_message_metrics,
)
from app.modules.messages.stream_guard import guard_channel_stream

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

    async def find_send_retry(self, command: SendMessageCommand) -> MessageResult | None:
        """Delegate the majority-read retry lookup to the message read boundary."""
        return await HistoryRepository(self._database, self._client).find_send_retry(command)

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
            original_timestamp, server_id = await guard_channel_stream(
                self._database, session, command.channel_id
            )
            now = datetime.now(UTC)
            await self._touch_server_stream(session, server_id, now)

            message = await self._redact_message(session, command, server_id, now)
            await self._database.message_reactions.delete_many(
                {
                    "message_id": command.message_id,
                    "channel_id": command.channel_id,
                    "server_id": server_id,
                },
                session=session,
            )
            await stage_activity(self._database, session, server_id, command.requester_id, now)
            await self._database.channel_streams.update_one(
                {"_id": command.channel_id, "deleted_at": None},
                {"$set": {"last_message_at": original_timestamp}},
                session=session,
            )
        return MessageResult.model_validate(message)

    async def _redact_message(self, session, command, server_id, now):
        """Retain one audited tombstone inside the caller's deletion transaction.

        Only the first foreign deletion stages an audit fact. A replay preserves
        its actor, timestamp and event ID; the caller also removes reactions while
        holding the same stream and message locks, preventing orphan memberships.
        """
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
                "mentions": [],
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
        return message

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
            original_timestamp, server_id = await guard_channel_stream(
                self._database, session, command.channel_id
            )
            now = datetime.now(UTC)
            await self._touch_server_stream(session, server_id, now)

            current = await self._database.messages.find_one(
                {
                    "_id": command.message_id,
                    "channel_id": command.channel_id,
                    "author_id": command.author_id,
                    "deleted_at": None,
                },
                session=session,
            )
            if current is None:
                raise MessageNotFoundError("Message not found")

            new_mentions = intersect_mentions(current.get("mentions") or [], command.content)

            updated = await self._database.messages.find_one_and_update(
                {
                    "_id": command.message_id,
                    "channel_id": command.channel_id,
                    "author_id": command.author_id,
                    "deleted_at": None,
                },
                {
                    "$set": {
                        "content": command.content,
                        "mentions": new_mentions,
                    },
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

    async def get_channel_history(
        self,
        channel_id: UUID,
        *,
        before: int | None = None,
        limit: int = 50,
        user_id: UUID | None = None,
    ) -> ChannelHistoryResponse:
        """Delegate the personalized page to the snapshot reader, never the broker."""
        return await HistoryRepository(self._database, self._client).read(
            channel_id, user_id, before, limit
        )

    async def get_channel_messages_after(
        self,
        channel_id: UUID,
        *,
        after: int,
        through: int | None = None,
        limit: int = 100,
    ) -> list[MessageResult]:
        """Read bounded recovery history through the maintained history adapter."""
        return await HistoryRepository(self._database, self._client).get_channel_messages_after(
            channel_id, after=after, through=through, limit=limit
        )

    async def get_channel_recovery_high_water(self, channel_id: UUID) -> int:
        """Read the durable recovery boundary through the history adapter."""
        return await HistoryRepository(
            self._database, self._client
        ).get_channel_recovery_high_water(channel_id)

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

    async def read_message_report_target(
        self,
        server_id: UUID,
        channel_id: UUID,
        message_id: UUID,
    ) -> MessageReportTargetDecisionResponse | None:
        """Read exact active server-message metadata in one primary snapshot.

        The terminal server fence, channel ownership/fence, and message scope are
        observed in one transaction. The message projection deliberately excludes
        content and every mutable presentation field. Private messages live in a
        separate collection and cannot satisfy this server-channel lookup.

        A positive result is a current observation rather than a lease: deletion may
        commit after this snapshot, while Servers retains any report it already wrote.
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
                return None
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
                return None
            message = await self._database.messages.find_one(
                {
                    "_id": message_id,
                    "server_id": server_id,
                    "channel_id": channel_id,
                    "deleted_at": None,
                },
                projection={"_id": 1, "author_id": 1, "created_at": 1},
                session=session,
            )
            if message is None:
                return None
            return MessageReportTargetDecisionResponse(
                server_id=server_id,
                channel_id=channel_id,
                message_id=message["_id"],
                author_user_id=message["author_id"],
                message_created_at=message["created_at"],
            )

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

            if command.recipients:
                mentions_outbox_doc = self._build_mentions_outbox_document(
                    message_id, command, sequence, command.recipients, message_time
                )
                await self._database.message_outbox.insert_one(mentions_outbox_doc, session=session)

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
            "mentions": [{"kind": m.kind, "target_id": m.target_id} for m in command.mentions],
        }

    @staticmethod
    def _build_mentions_outbox_document(
        message_id: UUID,
        command: SendMessageCommand,
        sequence: Int64,
        recipients: list[MentionRecipient],
        now: datetime,
    ) -> MessageOutboxDocument:
        payload: MessageMentionsCreatedPayload = {
            "server_id": command.server_id,
            "channel_id": command.channel_id,
            "message_id": message_id,
            "sequence": str(sequence),
            "recipients": [r.model_dump() for r in recipients],
        }
        return {
            "_id": uuid4(),
            "server_id": command.server_id,
            "channel_id": command.channel_id,
            "event_type": "communications.message_mentions_created.v1",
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
        removed = await self._server_deletions.purge_reactions_batch(
            {"channel_id": channel_id, "server_id": server_id}, batch_size
        )
        if removed:
            return removed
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
        """Purge up to batch_size message and mention outbox events for the channel.

        Returns the number of deleted documents (0 when empty).
        """
        cursor = self._database.message_outbox.find(
            {
                "channel_id": channel_id,
                "server_id": server_id,
                "event_type": {
                    "$in": [
                        "communications.message_created.v1",
                        "communications.message_mentions_created.v1",
                    ]
                },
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
                "event_type": {
                    "$in": [
                        "communications.message_created.v1",
                        "communications.message_mentions_created.v1",
                    ]
                },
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
                    stream = await self._validate_channel_purge(
                        session, channel_id, server_id, deletion_event_id
                    )
                    return await self._complete_channel_purge(
                        session,
                        stream,
                        channel_id,
                        server_id,
                        deletion_event_id,
                        candidate_purge_event_id,
                    )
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

    async def _validate_channel_purge(self, session, channel_id, server_id, deletion_event_id):
        """Require the matching terminal fence and complete cleanup before its receipt.

        Reactions, messages and obsolete creation events must all be absent in the
        transaction snapshot. A retained acknowledgement is deliberately excluded.
        """
        stream = await self._database.channel_streams.find_one({"_id": channel_id}, session=session)
        if stream is None or stream["server_id"] != server_id:
            raise ChannelDeletionContractError("Channel purge scope does not match")
        if stream.get("deleted_at") is None or stream.get("deletion_event_id") != deletion_event_id:
            raise ChannelDeletionContractError("Channel purge fence does not match")
        scope = {"channel_id": channel_id, "server_id": server_id}
        collections = (
            (self._database.message_reactions, scope, "reactions"),
            (self._database.messages, scope, "messages"),
            (
                self._database.message_outbox,
                {
                    **scope,
                    "event_type": {
                        "$in": [
                            "communications.message_created.v1",
                            "communications.message_mentions_created.v1",
                        ]
                    },
                },
                "outbox events",
            ),
        )
        for collection, query, name in collections:
            if await collection.count_documents(query, session=session, limit=1):
                raise RuntimeError(f"Channel still has remaining {name} to purge")
        return stream

    async def _complete_channel_purge(
        self,
        session,
        stream,
        channel_id,
        server_id,
        deletion_event_id,
        candidate_purge_event_id,
    ):
        """Record one completion or rearm its prior receipt in the caller's transaction.

        Replays preserve the original completion time and receipt ID. New receipts
        are staged only after scope validation proves every owned collection empty.
        """
        now = datetime.now(UTC)
        if stream.get("history_purged_at") is not None and stream.get("purge_event_id") is not None:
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

            rearmed = {
                "status": "pending",
                "available_at": now,
                "lease_id": None,
                "published_at": None,
                "failed_at": None,
                "purge_after": None,
                "last_error_code": None,
            }
            await self._database.message_outbox.update_one(
                {"_id": purge_event_id}, {"$set": rearmed}, session=session
            )
            outbox_doc.update(rearmed)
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
