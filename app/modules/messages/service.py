"""Transactional persistence service for channel text messages."""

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
    SequenceAllocationError,
)
from app.modules.messages.schemas import MessageResult, SendMessageCommand

MAX_TRANSACTION_ATTEMPTS = 5
RETRY_BACKOFF_SECONDS = 0.05


class MessageService:
    """Handle atomic message validation, sequence allocation, and outbox persistence."""

    def __init__(
        self,
        database: AsyncDatabase[dict[str, Any]],
        client: AsyncMongoClient[dict[str, Any]] | None = None,
    ) -> None:
        self._database = database
        self._client = client or database.client

    async def persist_channel_message(self, command: SendMessageCommand) -> MessageResult:
        """Persist a validated channel message within an atomic MongoDB transaction.

        Allocates a monotonic channel sequence, inserts the message document,
        persists the transactional outbox event, and handles duplicate commands
        idempotently without race conditions.
        """
        for attempt in range(1, MAX_TRANSACTION_ATTEMPTS + 1):
            try:
                return await self._execute_send_transaction(command)
            except DuplicateKeyError:
                # Idempotent response: return existing message if client_message_id collided.
                existing = await self._database.messages.find_one(
                    {
                        "author_id": command.author_id,
                        "client_message_id": command.client_message_id,
                    }
                )
                if existing is not None:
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
            sequence = await self._allocate_channel_sequence(session, command, now)

            message_doc = self._build_message_document(message_id, command, sequence, now)
            await self._database.messages.insert_one(message_doc, session=session)

            outbox_doc = self._build_outbox_document(message_id, command, sequence, now)
            await self._database.message_outbox.insert_one(outbox_doc, session=session)

        return MessageResult.model_validate(message_doc)

    async def _allocate_channel_sequence(
        self,
        session: AsyncClientSession,
        command: SendMessageCommand,
        now: datetime,
    ) -> Int64:
        stream = await self._database.channel_streams.find_one(
            {"_id": command.channel_id}, session=session
        )

        if stream is None:
            return await self._bootstrap_channel_stream(session, command, now)

        if stream.get("deleted_at") is not None:
            raise ChannelStreamFencedError(
                f"Channel stream {command.channel_id} is deleted or fenced"
            )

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
                    "last_message_at": now,
                }
            },
            session=session,
        )
        if updated.modified_count != 1:
            raise SequenceAllocationError(
                f"Sequence allocation conflict on channel {command.channel_id}"
            )

        return next_sequence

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
