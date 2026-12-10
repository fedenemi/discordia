"""Persist the terminal server fence, bounded purge, and owner acknowledgement."""

import asyncio
from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

from pymongo import AsyncMongoClient, ReadPreference, ReturnDocument
from pymongo.asynchronous.client_session import AsyncClientSession
from pymongo.asynchronous.database import AsyncDatabase
from pymongo.errors import DuplicateKeyError, OperationFailure
from pymongo.read_concern import ReadConcern
from pymongo.write_concern import WriteConcern

from app.modules.attachments.repository import stage_scope_cleanup
from app.modules.messages.documents import (
    MessageOutboxDocument,
    ServerHistoryDeletedPayload,
    ServerStreamDocument,
)
from app.modules.messages.exceptions import (
    ServerDeletionContractError,
    ServerStreamFencedError,
)

MAX_TRANSACTION_ATTEMPTS = 5
RETRY_BACKOFF_SECONDS = 0.05


class ServerDeletionRepository:
    """Own the durable server write guard and resumable deletion state machine."""

    def __init__(
        self,
        database: AsyncDatabase[dict[str, Any]],
        client: AsyncMongoClient[dict[str, Any]],
    ) -> None:
        self._database = database
        self._client = client

    async def touch(
        self,
        session: AsyncClientSession,
        server_id: UUID,
        now: datetime,
    ) -> ServerStreamDocument:
        """Write the server guard so a concurrent terminal fence forces a retry."""
        try:
            stream = await self._database.server_streams.find_one_and_update(
                {"_id": server_id, "deleted_at": None},
                {
                    "$set": {"write_guard": uuid4(), "last_message_at": now},
                    "$setOnInsert": {
                        "created_at": now,
                        "deleted_at": None,
                        "deletion_event_id": None,
                        "history_purged_at": None,
                        "purge_event_id": None,
                    },
                },
                upsert=True,
                return_document=ReturnDocument.AFTER,
                session=session,
            )
        except DuplicateKeyError as exc:
            raise ServerStreamFencedError(f"Server stream {server_id} is deleted") from exc
        if stream is None:
            raise ServerStreamFencedError(f"Server stream {server_id} is deleted")
        return stream

    async def is_deleted(
        self, server_id: UUID, *, session: AsyncClientSession | None = None
    ) -> bool:
        """Read the terminal fence from majority state or the caller's snapshot."""
        collection = self._database.server_streams
        if session is None:
            collection = collection.with_options(
                read_preference=ReadPreference.PRIMARY,
                read_concern=ReadConcern("majority"),
            )
        stream = await collection.find_one(
            {"_id": server_id}, projection={"deleted_at": 1}, session=session
        )
        return stream is not None and stream.get("deleted_at") is not None

    async def fence(
        self,
        server_id: UUID,
        deletion_event_id: UUID,
    ) -> ServerStreamDocument:
        """Commit one terminal server fence or return its idempotent replay."""
        for attempt in range(1, MAX_TRANSACTION_ATTEMPTS + 1):
            try:
                return await self._fence_once(server_id, deletion_event_id)
            except DuplicateKeyError:
                if attempt >= MAX_TRANSACTION_ATTEMPTS:
                    raise
            except OperationFailure as exc:
                if not exc.has_error_label("TransientTransactionError"):
                    raise
                if attempt >= MAX_TRANSACTION_ATTEMPTS:
                    raise
            await asyncio.sleep(RETRY_BACKOFF_SECONDS * attempt)
        raise RuntimeError(f"Failed to fence server {server_id}")

    async def _fence_once(
        self,
        server_id: UUID,
        deletion_event_id: UUID,
    ) -> ServerStreamDocument:
        now = datetime.now(UTC)
        stream = await self._database.server_streams.find_one({"_id": server_id})
        if stream is None:
            tombstone = self._new_tombstone(server_id, deletion_event_id, now)
            await self._database.server_streams.insert_one(tombstone)
            return tombstone
        if stream.get("deleted_at") is not None:
            if stream.get("deletion_event_id") == deletion_event_id:
                return stream
            raise ServerDeletionContractError(f"Server {server_id} has another deletion event")
        updated = await self._database.server_streams.find_one_and_update(
            {"_id": server_id, "deleted_at": None},
            {
                "$set": {
                    "write_guard": uuid4(),
                    "deleted_at": now,
                    "deletion_event_id": deletion_event_id,
                }
            },
            return_document=ReturnDocument.AFTER,
        )
        if updated is not None:
            return updated
        current = await self._database.server_streams.find_one({"_id": server_id})
        if current is not None and current.get("deletion_event_id") == deletion_event_id:
            return current
        if current is not None and current.get("deleted_at") is not None:
            raise ServerDeletionContractError(f"Server {server_id} has another deletion event")
        raise RuntimeError("server stream fence lost its active predicate")

    @staticmethod
    def _new_tombstone(
        server_id: UUID,
        deletion_event_id: UUID,
        now: datetime,
    ) -> ServerStreamDocument:
        return {
            "_id": server_id,
            "write_guard": uuid4(),
            "last_message_at": None,
            "created_at": now,
            "deleted_at": now,
            "deletion_event_id": deletion_event_id,
            "history_purged_at": None,
            "purge_event_id": None,
        }

    async def purge_messages_batch(self, server_id: UUID, batch_size: int = 500) -> int:
        """Drain scoped activity/counters before message history in bounded batches.

        The terminal fence already rejects new observations and sends. Unlike
        channel purge, terminal server purge removes these user/server facts;
        identifier-free global totals remain outside this deletion path.
        """
        if await stage_scope_cleanup(self._database, {"server_id": server_id}, batch_size):
            return 1
        for collection in ("message_reactions", "server_metric_days", "server_activity_days"):
            removed = await self._delete_batch(collection, {"server_id": server_id}, batch_size)
            if removed:
                return removed
        return await self._delete_batch("messages", {"server_id": server_id}, batch_size)

    async def purge_outbox_batch(self, server_id: UUID, batch_size: int = 500) -> int:
        """Delete obsolete events without deleting the terminal acknowledgement."""
        return await self._delete_batch(
            "message_outbox",
            {
                "server_id": server_id,
                "event_type": {"$ne": "communications.server_history_deleted.v1"},
            },
            batch_size,
        )

    async def purge_channel_streams_batch(self, server_id: UUID, batch_size: int = 500) -> int:
        """Delete one bounded batch of channel projections owned by a server."""
        return await self._delete_batch("channel_streams", {"server_id": server_id}, batch_size)

    async def purge_reactions_batch(self, scope: dict, batch_size: int = 500) -> int:
        """Drain one bounded batch after the owning channel/server fence is committed."""
        return await self._delete_batch("message_reactions", scope, batch_size)

    async def _delete_batch(
        self,
        collection_name: str,
        scope: dict[str, Any],
        batch_size: int,
    ) -> int:
        collection = self._database[collection_name]
        cursor = collection.find(scope, projection={"_id": 1}).limit(batch_size)
        documents = await cursor.to_list(length=batch_size)
        if not documents:
            return 0
        identifiers = [document["_id"] for document in documents]
        result = await collection.delete_many({**scope, "_id": {"$in": identifiers}})
        return result.deleted_count

    async def finalize(
        self,
        server_id: UUID,
        deletion_event_id: UUID,
        candidate_purge_event_id: UUID,
    ) -> tuple[ServerStreamDocument, MessageOutboxDocument]:
        """Atomically record purge completion and its durable owner acknowledgement."""
        for attempt in range(1, MAX_TRANSACTION_ATTEMPTS + 1):
            try:
                return await self._finalize_transaction(
                    server_id, deletion_event_id, candidate_purge_event_id
                )
            except OperationFailure as exc:
                if not exc.has_error_label("TransientTransactionError"):
                    raise
                if attempt >= MAX_TRANSACTION_ATTEMPTS:
                    raise
                await asyncio.sleep(RETRY_BACKOFF_SECONDS * attempt)
        raise RuntimeError(f"Failed to finalize purge for server {server_id}")

    async def _finalize_transaction(
        self,
        server_id: UUID,
        deletion_event_id: UUID,
        candidate_purge_event_id: UUID,
    ) -> tuple[ServerStreamDocument, MessageOutboxDocument]:
        async with (
            self._client.start_session() as session,
            await session.start_transaction(
                read_concern=ReadConcern("snapshot"),
                write_concern=WriteConcern("majority"),
                read_preference=ReadPreference.PRIMARY,
                max_commit_time_ms=3000,
            ),
        ):
            stream = await self._validated_fence(session, server_id, deletion_event_id)
            await self._assert_purge_empty(session, server_id)
            if stream.get("history_purged_at") is not None:
                outbox = await self._rearm_acknowledgement(session, stream)
                return stream, outbox
            now = datetime.now(UTC)
            result = await self._database.server_streams.update_one(
                {"_id": server_id, "history_purged_at": None},
                {"$set": {"history_purged_at": now, "purge_event_id": candidate_purge_event_id}},
                session=session,
            )
            if result.modified_count != 1:
                raise RuntimeError("server purge completion lost its active predicate")
            outbox = self._build_acknowledgement(
                candidate_purge_event_id, server_id, deletion_event_id, now
            )
            await self._database.message_outbox.insert_one(outbox, session=session)
            stream["history_purged_at"] = now
            stream["purge_event_id"] = candidate_purge_event_id
            return stream, outbox

    async def _validated_fence(
        self,
        session: AsyncClientSession,
        server_id: UUID,
        deletion_event_id: UUID,
    ) -> ServerStreamDocument:
        stream = await self._database.server_streams.find_one({"_id": server_id}, session=session)
        if stream is None or stream.get("deleted_at") is None:
            raise ServerDeletionContractError(f"Server {server_id} is not fenced")
        if stream.get("deletion_event_id") != deletion_event_id:
            raise ServerDeletionContractError(
                f"Server {server_id} fence does not match deletion event"
            )
        return stream

    async def _assert_purge_empty(
        self,
        session: AsyncClientSession,
        server_id: UUID,
    ) -> None:
        scopes = (
            (self._database.message_reactions, {"server_id": server_id}),
            (self._database.server_metric_days, {"server_id": server_id}),
            (self._database.server_activity_days, {"server_id": server_id}),
            (self._database.messages, {"server_id": server_id}),
            (self._database.channel_streams, {"server_id": server_id}),
            (
                self._database.message_outbox,
                {
                    "server_id": server_id,
                    "event_type": {"$ne": "communications.server_history_deleted.v1"},
                },
            ),
        )
        for collection, scope in scopes:
            if await collection.count_documents(scope, session=session, limit=1):
                raise RuntimeError(f"Server {server_id} still has owned data to purge")

    async def _rearm_acknowledgement(
        self,
        session: AsyncClientSession,
        stream: ServerStreamDocument,
    ) -> MessageOutboxDocument:
        purge_event_id = stream.get("purge_event_id")
        purged_at = stream.get("history_purged_at")
        deletion_event_id = stream.get("deletion_event_id")
        if purge_event_id is None or purged_at is None or deletion_event_id is None:
            raise ServerDeletionContractError("Purged server stream is incomplete")
        outbox = await self._database.message_outbox.find_one(
            {"_id": purge_event_id}, session=session
        )
        if outbox is None:
            outbox = self._build_acknowledgement(
                purge_event_id, stream["_id"], deletion_event_id, purged_at
            )
            await self._database.message_outbox.insert_one(outbox, session=session)
            return outbox
        if outbox["status"] == "pending":
            return outbox
        now = datetime.now(UTC)
        cleared = {
            "status": "pending",
            "available_at": now,
            "lease_id": None,
            "published_at": None,
            "failed_at": None,
            "purge_after": None,
            "last_error_code": None,
        }
        await self._database.message_outbox.update_one(
            {"_id": purge_event_id}, {"$set": cleared}, session=session
        )
        return outbox | cleared

    @staticmethod
    def _build_acknowledgement(
        purge_event_id: UUID,
        server_id: UUID,
        deletion_event_id: UUID,
        purged_at: datetime,
    ) -> MessageOutboxDocument:
        payload: ServerHistoryDeletedPayload = {
            "server_id": server_id,
            "deletion_event_id": deletion_event_id,
            "purged_at": purged_at,
        }
        return {
            "_id": purge_event_id,
            "server_id": server_id,
            "event_type": "communications.server_history_deleted.v1",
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
