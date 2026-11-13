"""Persist private conversations independently of server deletion and channel streams.

The pair key, author attempt key and per-conversation sequence have unique indexes.
Every new send commits the pair, message, counter, global metric and one
content-free ``communications.direct_message_created.v1`` outbox row together. A
failed first send leaves no empty conversation and no event. Tombstones retain an
original-content digest only for retry comparison; the original text is never
retained after delete.
"""

import asyncio
import hashlib
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

from bson.int64 import Int64
from pymongo import ReadPreference, ReturnDocument
from pymongo.errors import DuplicateKeyError, OperationFailure, PyMongoError
from pymongo.read_concern import ReadConcern
from pymongo.write_concern import WriteConcern

from app.modules.attachments.repository import associate, stage_message_cleanup
from app.modules.messages.direct_schemas import (
    RECENT_ACTIVITY_DAYS,
    DirectActivity,
    DirectActivityPage,
    DirectConversation,
    DirectConversationPage,
    DirectDelete,
    DirectEdit,
    DirectHistory,
    DirectMessage,
    DirectSend,
)
from app.modules.messages.direct_service import DirectError
from app.modules.messages.documents import DirectMessageCreatedPayload, MessageOutboxDocument
from app.modules.messages.exceptions import MessageValidationError
from app.modules.messages.metrics import stage_global_send_count


def pair_key(user: UUID, other: UUID) -> str:
    """Make opposite-direction first sends compete on one immutable pair key."""
    return ":".join(sorted((str(user), str(other))))


def _model(model, document):
    return model.model_validate({**document, "id": document["_id"]})


def _created_event(message: dict) -> MessageOutboxDocument:
    """Describe a newly committed private message for Notifications push.

    The row is inserted in the send transaction, so an aborted or conflicting
    attempt leaves no event and a committed message always has exactly one.
    Publication is at least once: every retry reuses the stable ``_id`` as the
    event ID, so the consumer can recognize redelivery. The row has no
    ``server_id``/``channel_id``, keeping it outside community purge scopes, and
    copies no text, attachment metadata, digest or client attempt ID out of
    ``direct_messages``.
    """
    payload: DirectMessageCreatedPayload = {
        "conversation_id": message["conversation_id"],
        "message_id": message["_id"],
        "author_id": message["author_id"],
        "recipient_id": message["recipient_id"],
        "sequence": str(message["sequence"]),
        "created_at": message["created_at"],
    }
    return {
        "_id": uuid4(),
        "event_type": "communications.direct_message_created.v1",
        "payload": payload,
        "created_at": message["created_at"],
        "status": "pending",
        "available_at": message["created_at"],
        "lease_id": None,
        "attempt_count": 0,
        "published_at": None,
        "failed_at": None,
        "last_error_code": None,
        "purge_after": None,
    }


def _matching_attempt(document, command: DirectSend) -> DirectMessage | None:
    """Compare immutable original input even after author edits or text redaction."""
    if document is None:
        return None
    digest = hashlib.sha256(command.content.encode()).hexdigest()
    if (
        document["recipient_id"] != command.recipient_id
        or document["digest"] != digest
        or document.get("attachment_ids", []) != command.attachment_ids
    ):
        raise DirectError("conflict")
    return _model(DirectMessage, document)


class DirectRepository:
    """Own operation-scoped primary snapshot transactions with bounded retry.

    A duplicate unique key aborts the entire attempt, including sequence and metric
    changes. Reading the winning attempt on the next snapshot resolves replay or
    conflict. Unknown commit results retry only that commit, never the operation.
    """

    def __init__(self, database, client=None) -> None:
        self.db = database
        self.client = client or database.client

    async def recent_activity(
        self, user: UUID, limit: int, cursor: UUID | None
    ) -> DirectActivityPage:
        """Page immutable received facts on the recipient/time index, never private text.

        Descending immutable anchors exclude newer arrivals from subsequent pages.
        An anchor is looked up under the same recipient/window predicate so foreign,
        unknown and expired cursors are indistinguishable. Edits/deletions preserve
        metadata; no cross-conversation scan, contact lookup or new send occurs.
        """
        if not 1 <= limit <= 50:
            raise DirectError("invalid_request")
        now = datetime.now(UTC)
        query = {
            "recipient_id": user,
            "created_at": {"$gte": now - timedelta(days=RECENT_ACTIVITY_DAYS), "$lte": now},
        }
        projection = {
            "_id": 1,
            "conversation_id": 1,
            "author_id": 1,
            "sequence": 1,
            "created_at": 1,
        }
        if cursor is not None:
            anchor = await self.db.direct_messages.find_one({**query, "_id": cursor}, projection)
            if anchor is None:
                raise DirectError("invalid_request")
            query["$or"] = [
                {"created_at": {"$lt": anchor["created_at"]}},
                {"created_at": anchor["created_at"], "_id": {"$lt": cursor}},
            ]
        rows = await (
            self.db.direct_messages.find(query, projection)
            .hint("ix_direct_recipient_activity")
            .sort([("created_at", -1), ("_id", -1)])
            .limit(limit + 1)
            .max_time_ms(2000)
            .to_list(length=limit + 1)
        )
        items = [_model(DirectActivity, row) for row in rows[:limit]]
        return DirectActivityPage(
            items=items, next_cursor=items[-1].id if len(rows) > limit else None
        )

    async def _commit(self, session) -> None:
        """Resolve ambiguous commits on the same session without reapplying writes."""
        for attempt in range(5):
            try:
                await session.commit_transaction()
                return
            except PyMongoError as error:
                if error.has_error_label("TransientTransactionError") and not error.has_error_label(
                    "UnknownTransactionCommitResult"
                ):
                    raise
                if not error.has_error_label("UnknownTransactionCommitResult") or attempt == 4:
                    raise DirectError("unavailable") from error
                await asyncio.sleep(0.01 * (attempt + 1))

    async def _transaction(self, operation: Callable[[Any], Awaitable[Any]]):
        """Retry aborted contention only, preserving the unique attempt and pair indexes."""
        for attempt in range(5):
            try:
                async with self.client.start_session() as session:
                    await session.start_transaction(
                        read_concern=ReadConcern("snapshot"),
                        write_concern=WriteConcern("majority"),
                        read_preference=ReadPreference.PRIMARY,
                        max_commit_time_ms=3000,
                    )
                    result = await operation(session)
                    await self._commit(session)
                    return result
            except (DuplicateKeyError, OperationFailure) as error:
                if not isinstance(error, DuplicateKeyError) and not error.has_error_label(
                    "TransientTransactionError"
                ):
                    raise DirectError("unavailable") from error
                if attempt == 4:
                    raise DirectError("unavailable") from error
                await asyncio.sleep(0.01 * (attempt + 1))
            except PyMongoError as error:
                raise DirectError("unavailable") from error

    async def send(self, author: UUID, command: DirectSend) -> DirectMessage:
        """Commit a new send, or return the current state of the original matching attempt.

        The immutable digest is compared even after edits or redaction. Reusing an
        attempt for different original text or another recipient is always a conflict.
        Only a new message stages the push outbox event; a replay returns before any
        write, so retries never notify the recipient twice for one message.
        """
        digest = hashlib.sha256(command.content.encode()).hexdigest()

        async def write(session):
            existing = await self.db.direct_messages.find_one(
                {"author_id": author, "client_message_id": command.client_message_id},
                session=session,
            )
            if existing is not None:
                return _matching_attempt(existing, command)
            conversation = await self._allocate(session, author, command.recipient_id)
            document = {
                "_id": uuid4(),
                "conversation_id": conversation["_id"],
                "author_id": author,
                "recipient_id": command.recipient_id,
                "client_message_id": command.client_message_id,
                "digest": digest,
                "content": command.content,
                "sequence": conversation["last_sequence"],
                "created_at": conversation["updated_at"],
                "revision": Int64(0),
            }
            if command.attachment_ids:
                document["attachments"] = await associate(
                    self.db, session, command, author, document["_id"]
                )
                document["attachment_ids"] = command.attachment_ids
            await self.db.direct_messages.insert_one(document, session=session)
            await stage_global_send_count(self.db, session, document["created_at"])
            await self.db.message_outbox.insert_one(_created_event(document), session=session)
            return _model(DirectMessage, document)

        return await self._transaction(write)

    async def replay(self, author: UUID, command: DirectSend) -> DirectMessage | None:
        """Resolve majority-committed attempts before calling Users for a new recipient.

        This read is an optimization and recovery path, not a uniqueness guarantee:
        send repeats the comparison in its own transaction after external admission.
        """
        existing = await self.db.direct_messages.find_one(
            {"author_id": author, "client_message_id": command.client_message_id}
        )
        return _matching_attempt(existing, command)

    async def _allocate(self, session, author: UUID, recipient: UUID) -> dict:
        """Serialize pair creation and sequence allocation on the same unique pair row."""
        now = datetime.now(UTC)
        # BSON stores milliseconds; first ACK and a later replay must match exactly.
        now = now.replace(microsecond=now.microsecond // 1000 * 1000)
        key = pair_key(author, recipient)
        conversation = await self.db.direct_conversations.find_one(
            {"pair_key": key}, session=session
        )
        if conversation is None:
            conversation = {
                "_id": uuid4(),
                "pair_key": key,
                "participants": sorted((author, recipient), key=str),
                "created_at": now,
                "updated_at": now,
                "last_sequence": Int64(1),
            }
            await self.db.direct_conversations.insert_one(conversation, session=session)
            return conversation
        if conversation["last_sequence"] >= 9223372036854775807:
            raise DirectError("unavailable")
        return await self.db.direct_conversations.find_one_and_update(
            {"_id": conversation["_id"]},
            {"$inc": {"last_sequence": Int64(1)}, "$set": {"updated_at": now}},
            return_document=ReturnDocument.AFTER,
            session=session,
        )

    async def conversation(self, conversation_id: UUID) -> DirectConversation | None:
        document = await self.db.direct_conversations.find_one({"_id": conversation_id})
        return _model(DirectConversation, document) if document else None

    async def with_user(self, user: UUID, other: UUID) -> DirectConversation | None:
        document = await self.db.direct_conversations.find_one({"pair_key": pair_key(user, other)})
        return _model(DirectConversation, document) if document else None

    async def conversations(
        self, user: UUID, limit: int, cursor: UUID | None
    ) -> DirectConversationPage:
        """Page immutable creation order, so incoming sends cannot move page anchors."""
        query: dict = {"participants": user}
        if cursor is not None:
            anchor = await self.db.direct_conversations.find_one({"_id": cursor, **query})
            if anchor is None:
                raise DirectError("invalid_request")
            query["$or"] = [
                {"created_at": {"$lt": anchor["created_at"]}},
                {"created_at": anchor["created_at"], "_id": {"$lt": cursor}},
            ]
        rows = (
            await self.db.direct_conversations.find(query)
            .sort([("created_at", -1), ("_id", -1)])
            .limit(limit + 1)
            .to_list(length=limit + 1)
        )
        items = [_model(DirectConversation, row) for row in rows[:limit]]
        return DirectConversationPage(
            items=items, next_cursor=items[-1].id if len(rows) > limit else None
        )

    async def history(
        self, conversation_id: UUID, after: int, through: int | None, limit: int
    ) -> DirectHistory:
        """Capture a finite recovery boundary and bounded rows in one primary snapshot.

        Subsequent pages reuse through; concurrent sends cannot extend that recovery
        indefinitely. Tombstones are returned so every creation position survives.
        """

        async def read(session):
            conversation = await self.db.direct_conversations.find_one(
                {"_id": conversation_id}, session=session
            )
            if conversation is None:
                raise DirectError("not_found")
            high = int(conversation["last_sequence"])
            bound = high if through is None else through
            if after > bound or bound > high:
                raise DirectError("invalid_request")
            rows = (
                await self.db.direct_messages.find(
                    {"conversation_id": conversation_id, "sequence": {"$gt": after, "$lte": bound}},
                    session=session,
                )
                .sort("sequence", 1)
                .limit(limit + 1)
                .to_list(length=limit + 1)
            )
            items = [_model(DirectMessage, row) for row in rows[:limit]]
            return DirectHistory(
                items=items,
                has_more=len(rows) > limit,
                through=bound,
                next_cursor=items[-1].sequence if len(rows) > limit else None,
            )

        return await self._transaction(read)

    async def mutate(self, author: UUID, command: DirectEdit | DirectDelete) -> DirectMessage:
        """Serialize author mutations on the message row, keeping its original position.

        Deletes are idempotent; edits of tombstones and nonauthor targets are masked.
        Concurrent mutations retry against the winning revision and cannot restore text.
        """

        async def write(session):
            query = {
                "_id": command.message_id,
                "conversation_id": command.conversation_id,
                "author_id": author,
            }
            existing = await self.db.direct_messages.find_one(query, session=session)
            if existing is None:
                raise DirectError("not_found")
            if existing.get("deleted_at") is not None:
                if isinstance(command, DirectEdit):
                    raise DirectError("not_found")
                return _model(DirectMessage, existing)
            if (
                isinstance(command, DirectEdit)
                and not command.content.strip()
                and not existing.get("attachments")
            ):
                raise MessageValidationError("Message needs text or attachments")
            if not isinstance(command, DirectEdit) and existing.get("attachments"):
                await stage_message_cleanup(self.db, session, command.message_id)
            changes = (
                {"content": command.content, "edited_at": datetime.now(UTC)}
                if isinstance(command, DirectEdit)
                else {"content": None, "deleted_at": datetime.now(UTC), "attachments": []}
            )
            document = await self.db.direct_messages.find_one_and_update(
                query,
                {"$set": changes, "$inc": {"revision": Int64(1)}},
                return_document=ReturnDocument.AFTER,
                session=session,
            )
            return _model(DirectMessage, document)

        return await self._transaction(write)
