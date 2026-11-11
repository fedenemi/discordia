"""Persist atomic private-call decisions and independent socket leases in MongoDB.

One document contains both reserved user IDs, so a partial unique multikey index
prevents overlapping calls without cross-document transactions or a new leader.
The owning database handle supplies primary reads and majority writes. Broker
publication follows writes and may be lost; authorized state reconciliation heals
control delivery. Negotiation data is deliberately absent from this repository.
"""

from datetime import datetime, timedelta
from uuid import UUID

from bson.int64 import Int64
from pydantic import ValidationError
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError, PyMongoError

from app.modules.calls.schemas import LIVE_STATES, CallRecord
from app.modules.calls.service import LEASE_SECONDS, CallError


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


class CallRepository:
    """Implement shared compare-and-set writes and collection-scoped call queries.

    Expired records still reserve users until an application expiry transition
    succeeds. TTL is only terminal-record retention, never the call timeout.
    No runtime schema creation, deletion privilege or database session is needed.
    """

    def __init__(self, database) -> None:
        self.collection = database["private_calls"]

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
        """
        document = record.model_dump()
        document["_id"] = document.pop("id")
        document["participants"] = list(document["participants"])
        document["revision"] = Int64(record.revision)
        try:
            await self.collection.insert_one(document)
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
        users from the unique live index in the same atomic write.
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
        try:
            return _record(
                await self.collection.find_one_and_update(
                    query, stages, return_document=ReturnDocument.AFTER
                )
            )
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
