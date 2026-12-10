"""Persist atomic private-call decisions and independent socket leases in MongoDB.

One document contains both reserved user IDs, so a partial unique multikey index
prevents overlapping calls without a new leader. The owning database handle
supplies primary reads and majority writes. Broker state hints follow writes and
may be lost; authorized state reconciliation heals control delivery. Negotiation
data is deliberately absent from this repository.

The two writes that start or stop ringing also stage a content-free outbox row
for Notifications push, in one MongoDB transaction with the call write. The
transaction exists only to pair those two documents: a ringing call always has
its event and an aborted or losing write leaves none. Call correctness still
rests on the unique index and the revision predicate, not on the transaction.
"""

import asyncio
from collections.abc import Awaitable, Callable
from datetime import datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

from bson.int64 import Int64
from pydantic import ValidationError
from pymongo import ReadPreference, ReturnDocument
from pymongo.errors import DuplicateKeyError, PyMongoError
from pymongo.read_concern import ReadConcern
from pymongo.write_concern import WriteConcern

from app.modules.calls.schemas import LIVE_STATES, CallRecord
from app.modules.calls.service import LEASE_SECONDS, CallError
from app.modules.messages.documents import MessageOutboxDocument, PrivateCallRingPayload

TRANSACTION_ATTEMPTS = 5


def _record(document: dict | None) -> CallRecord | None:
    """Validate stored metadata before it can select a recipient or endpoint."""
    if document is None:
        return None
    value = {**document, "id": document["_id"]}
    del value["_id"]
    try:
        return CallRecord.model_validate(value)
    except ValidationError as error:
        raise CallError("unavailable") from error


def _expiry_expression() -> dict:
    """Derive the next deadline from the current stored leases after an atomic update.

    Using fields from the document prevents an acceptance or heartbeat from
    overwriting a peer's concurrent lease renewal with an earlier read snapshot.
    """
    return {
        "$cond": [
            {"$eq": ["$state", "ringing"]},
            {"$min": ["$caller_expires_at", "$ring_deadline"]},
            {"$min": ["$caller_expires_at", "$callee_expires_at"]},
        ]
    }


def _ring_event(
    event_type: str, record: CallRecord, at: datetime, facts: dict[str, Any]
) -> MessageOutboxDocument:
    """Build the pending outbox row for one ringing transition of ``record``.

    The row copies only the four identifiers every ringing event shares plus the
    transition ``facts``. Endpoint IDs, leases and the start ``request_id`` never
    leave ``private_calls``. Each committed transition inserts exactly one row;
    publication is at least once, and every retry reuses the row ``_id`` as the
    event ID so the consumer can recognize redelivery.
    """
    payload: PrivateCallRingPayload = {
        "call_id": record.id,
        "conversation_id": record.conversation_id,
        "caller_id": record.caller_id,
        "callee_id": record.callee_id,
        **facts,
    }
    return {
        "_id": uuid4(),
        "event_type": event_type,
        "payload": payload,
        "created_at": at,
        "status": "pending",
        "available_at": at,
        "lease_id": None,
        "attempt_count": 0,
        "published_at": None,
        "failed_at": None,
        "last_error_code": None,
        "purge_after": None,
    }


def ringing_event(record: CallRecord) -> MessageOutboxDocument:
    """Announce a newly reserved call so Notifications can ring hidden devices."""
    return _ring_event(
        "communications.private_call_ringing.v1",
        record,
        record.created_at,
        {"started_at": record.created_at, "ring_deadline": record.ring_deadline},
    )


def ring_ended_event(updated: CallRecord, at: datetime) -> MessageOutboxDocument:
    """Announce why ringing stopped, given the record that left ``ringing``.

    Acceptance keeps the call alive and is reported as ``answered``; every other
    exit is terminal and reuses the call's end reason. The callee's devices that
    did not answer use this to stop ringing, whoever made the decision.
    """
    outcome = "answered" if updated.state == "active" else updated.reason
    return _ring_event(
        "communications.private_call_ring_ended.v1",
        updated,
        at,
        {"outcome": outcome, "ended_at": at},
    )


class CallRepository:
    """Implement shared compare-and-set writes and collection-scoped call queries.

    Expired records still reserve users until an application expiry transition
    succeeds. TTL is only terminal-record retention, never the call timeout.
    No runtime schema creation or deletion privilege is needed. A session is
    opened only for the two ringing transitions that stage an outbox row.
    """

    def __init__(self, database) -> None:
        self.collection = database["private_calls"]
        self.outbox = database["message_outbox"]
        self.client = database.client

    async def _commit(self, session) -> None:
        """Resolve an ambiguous commit on the same session without reapplying writes."""
        for attempt in range(TRANSACTION_ATTEMPTS):
            try:
                await session.commit_transaction()
                return
            except PyMongoError as error:
                if (
                    not error.has_error_label("UnknownTransactionCommitResult")
                    or attempt == TRANSACTION_ATTEMPTS - 1
                ):
                    raise
                await asyncio.sleep(0.01 * (attempt + 1))

    async def _transaction(self, operation: Callable[[Any], Awaitable[Any]]):
        """Commit a call write with its outbox row, retrying only transient aborts.

        Two transitions of one call (accept racing reject, or two devices starting)
        conflict on the same document or index entry. MongoDB aborts the loser with
        a transient label; the retry then re-evaluates the revision predicate or
        unique index against the winner, so it reports the same outcome as the
        earlier single-document write did. A duplicate key is that outcome for a
        start and is returned to the caller untouched. Any other failure, including
        a commit whose result stays unknown, surfaces as ``unavailable``: the
        caller reads the call again instead of assuming either result.
        """
        for attempt in range(TRANSACTION_ATTEMPTS):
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
            except DuplicateKeyError:
                raise
            except PyMongoError as error:
                if (
                    not error.has_error_label("TransientTransactionError")
                    or attempt == TRANSACTION_ATTEMPTS - 1
                ):
                    raise CallError("unavailable") from error
                await asyncio.sleep(0.01 * (attempt + 1))

    async def _one(self, query: dict) -> CallRecord | None:
        """Read a scoped record without exposing driver response details as public errors."""
        try:
            return _record(await self.collection.find_one(query))
        except PyMongoError as error:
            raise CallError("unavailable") from error

    async def get(self, call_id: UUID, user: UUID) -> CallRecord | None:
        """Mask foreign and absent calls with the same participant-scoped query."""
        return await self._one({"_id": call_id, "participants": user})

    async def active(self, user: UUID) -> CallRecord | None:
        """Use the same predicate as the unique live-participant index."""
        return await self._one({"participants": user, "state": {"$in": LIVE_STATES}})

    async def attempt(self, user: UUID, request: UUID) -> CallRecord | None:
        """Recover a caller's retained result after a lost acknowledgement or restart."""
        return await self._one({"caller_id": user, "request_id": request})

    async def create(self, record: CallRecord) -> CallRecord:
        """Reserve both users atomically; recover an identical concurrent start.

        An ambiguous insert returns unavailable; retrying the original request ID
        resolves its retained result. It must never be retried with a fresh ID by
        infrastructure code, which could create another call after completion.
        The ringing event commits with the insert, so only a call that really
        reserved both users is announced and a recovered attempt adds no event.
        """
        document = record.model_dump()
        document["_id"] = document.pop("id")
        document["participants"] = list(document["participants"])
        document["revision"] = Int64(record.revision)

        async def write(session) -> None:
            await self.collection.insert_one(document, session=session)
            await self.outbox.insert_one(ringing_event(record), session=session)

        try:
            await self._transaction(write)
            return record
        except DuplicateKeyError:
            previous = await self.attempt(record.caller_id, record.request_id)
            if previous is None:
                raise CallError("busy") from None
            if previous.conversation_id != record.conversation_id:
                raise CallError("conflict") from None
            return previous
        except PyMongoError as error:
            raise CallError("unavailable") from error

    async def change(
        self, record: CallRecord, changes: dict, now: datetime, *, expired: bool = False
    ) -> CallRecord | None:
        """Change one observed live revision only while its deadline predicate holds.

        Expiry and renewal serialize on this same document. A later accepted call
        cannot be ended using an earlier ringing revision. Ending removes both
        users from the unique live index in the same atomic write. A change that
        leaves ``ringing`` commits its ring-ended event with the call write; a
        change that matched nothing stages nothing.
        """
        query = {
            "_id": record.id,
            "revision": record.revision,
            "state": record.state,
            "expires_at": {"$lte" if expired else "$gt": now},
        }
        stages = [{"$set": {**changes, "revision": {"$add": ["$revision", Int64(1)]}}}]
        if changes.get("state") != "ended":
            stages.append({"$set": {"expires_at": _expiry_expression()}})

        async def write(session=None) -> CallRecord | None:
            updated = _record(
                await self.collection.find_one_and_update(
                    query, stages, return_document=ReturnDocument.AFTER, session=session
                )
            )
            if updated is not None and session is not None:
                await self.outbox.insert_one(ring_ended_event(updated, now), session=session)
            return updated

        try:
            if record.state == "ringing":
                return await self._transaction(write)
            return await write()
        except PyMongoError as error:
            raise CallError("unavailable") from error

    async def renew(self, call_id: UUID, endpoint: UUID, now: datetime) -> None:
        """Renew one selected socket without advancing public state or its peer lease.

        An expired call cannot be revived, even if no expiry worker has visited it.
        The pipeline computes the next deadline from both current stored leases.
        """
        deadline = now + timedelta(seconds=LEASE_SECONDS)
        query = {
            "_id": call_id,
            "state": {"$in": LIVE_STATES},
            "expires_at": {"$gt": now},
            "$or": [{"caller_endpoint": endpoint}, {"callee_endpoint": endpoint}],
        }
        stages = [
            {
                "$set": {
                    field: {"$cond": [{"$eq": [f"${owner}", endpoint]}, deadline, f"${field}"]}
                    for field, owner in (
                        ("caller_expires_at", "caller_endpoint"),
                        ("callee_expires_at", "callee_endpoint"),
                    )
                }
            },
            {"$set": {"expires_at": _expiry_expression()}},
        ]
        try:
            await self.collection.update_one(query, stages)
        except PyMongoError as error:
            raise CallError("unavailable") from error

    async def due(self, now: datetime) -> list[CallRecord]:
        """Read at most one hundred due calls per pass using the deadline index."""
        try:
            documents = (
                await self.collection.find(
                    {"state": {"$in": LIVE_STATES}, "expires_at": {"$lte": now}}
                )
                .sort("expires_at", 1)
                .limit(100)
                .to_list(length=100)
            )
            return [_record(document) for document in documents]
        except PyMongoError as error:
            raise CallError("unavailable") from error
