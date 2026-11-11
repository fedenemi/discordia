"""Durable reservations and transaction-local attachment association.

The same document is changed by association, cancellation, expiry and cleanup.
MongoDB write conflicts make those transitions exclusive across instances. Bytes
never enter MongoDB. A known object ID is recorded before any provider request,
so restart recovery never relies on a response that may have been lost.
"""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError

from app.modules.messages.attachment_schemas import EXTENSIONS
from app.modules.messages.exceptions import MessageValidationError


class AttachmentNotFound(Exception):
    """Mask absent, foreign and no-longer-downloadable references alike."""


def reference(doc):
    """Publish only immutable metadata and a relative authorized download URL."""
    return {
        "id": doc["_id"],
        **{key: doc[key] for key in ("filename", "content_type", "size")},
        "url": f"/api/v1/messages/attachments/{doc['_id']}/content",
    }


def destination(command):
    return {
        "channel_id": getattr(command, "channel_id", None),
        "recipient_id": getattr(command, "recipient_id", None),
    }


async def associate(database, session, command, author, message_id):
    """Consume every ready, owned, live reference in the message transaction.

    All-or-nothing rollback includes stream allocation and metrics. Writes contend
    with expiry/cancellation on these exact rows; a snapshot-only read would permit
    deletion to race a successful send. IDs remain stored for replay comparisons.
    """
    references = []
    for identifier in command.attachment_ids:
        doc = await database.message_attachments.find_one_and_update(
            {
                "_id": identifier,
                "owner_id": author,
                "client_message_id": command.client_message_id,
                **destination(command),
                "state": "ready",
                "expires_at": {"$gt": datetime.now(UTC)},
            },
            {"$set": {"state": "attached", "message_id": message_id}},
            session=session,
            return_document=ReturnDocument.AFTER,
        )
        if doc is None:
            raise MessageValidationError("Attachment is unavailable for this message attempt")
        references.append(reference(doc))
    return references


async def stage_message_cleanup(database, session, message_id):
    """Retire bytes in the same transaction that redacts their owning message.

    Download admission also checks the active message, so stale broker metadata
    cannot grant access after commit. The worker performs provider I/O later.
    """
    await database.message_attachments.update_many(
        {"message_id": message_id, "state": "attached"},
        {"$set": {"state": "cleanup", "available_at": datetime.now(UTC)}},
        session=session,
    )


async def stage_scope_cleanup(database, scope, limit=500):
    """Retire a bounded batch before a fenced channel/server loses message references.

    Reservations share server/channel scope even before a message exists. Fences
    deny downloads immediately; durable cleanup survives subsequent history purge.
    """
    rows = (
        await database.message_attachments.find(
            {**scope, "state": {"$in": ["reserved", "uploading", "ready", "attached"]}},
            {"_id": 1},
        )
        .limit(limit)
        .to_list(length=limit)
    )
    if not rows:
        return 0
    await database.message_attachments.update_many(
        {"_id": {"$in": [row["_id"] for row in rows]}},
        {"$set": {"state": "cleanup", "available_at": datetime.now(UTC) + timedelta(seconds=120)}},
    )
    return len(rows)


class AttachmentRepository:
    """Expose atomic lifecycle predicates; application policy supplies trusted scope."""

    def __init__(self, database):
        self.db = database
        self.rows = database.message_attachments

    async def reserve(self, owner, request, server_id, provider):
        """A UUID is an immutable reservation attempt, never an overwrite capability."""
        payload = request.model_dump(exclude={"id"})
        now = datetime.now(UTC)
        doc = {
            "_id": request.id,
            "owner_id": owner,
            **payload,
            "server_id": server_id,
            "object_id": f"attachment-{uuid4()}.{EXTENSIONS[request.content_type]}",
            "provider": provider,
            "state": "reserved",
            "created_at": now,
            "expires_at": now + timedelta(hours=24),
            "available_at": now,
            "lease_id": None,
            "lease_until": now,
            "attempts": 0,
            "message_id": None,
        }
        try:
            await self.rows.insert_one(doc)
        except DuplicateKeyError as exc:
            existing = await self.rows.find_one({"_id": request.id, "owner_id": owner})
            if existing is None:
                raise AttachmentNotFound from exc
            if any(existing[key] != value for key, value in payload.items()):
                raise MessageValidationError(
                    "Attachment reservation already has different metadata"
                ) from exc
            if existing["state"] in {"cleanup", "deleted"} or existing["expires_at"] <= now:
                raise MessageValidationError("Attachment reservation expired or cancelled") from exc
            return existing
        return doc

    async def owned(self, identifier, owner):
        doc = await self.rows.find_one({"_id": identifier, "owner_id": owner})
        if doc is None:
            raise AttachmentNotFound
        return doc

    async def claim_upload(self, doc):
        """Block simultaneous uploads and cleanup until the bounded provider call settles."""
        now = datetime.now(UTC)
        claimed = await self.rows.find_one_and_update(
            {"_id": doc["_id"], "state": "reserved", "expires_at": {"$gt": now}},
            {
                "$set": {
                    "state": "uploading",
                    "lease_id": uuid4(),
                    "lease_until": now + timedelta(seconds=120),
                }
            },
            return_document=ReturnDocument.AFTER,
        )
        if claimed is None:
            raise MessageValidationError("Attachment upload is unavailable or in progress")
        return claimed

    async def ready(self, doc):
        """Only the holder of the upload/recovery lease may publish availability."""
        result = await self.rows.update_one(
            {"_id": doc["_id"], "state": "uploading", "lease_id": doc["lease_id"]},
            {"$set": {"state": "ready", "lease_until": datetime.now(UTC), "lease_id": None}},
        )
        if result.matched_count != 1:
            raise MessageValidationError("Attachment upload was cancelled")

    async def cancel(self, identifier, owner):
        """Cancellation competes with association; attached objects cannot be cancelled.

        Keep a settling interval even for an in-flight upload. Its ready transition
        will fail, and cleanup deletes the known object after the request deadline.
        """
        doc = await self.owned(identifier, owner)
        if doc["state"] in {"cleanup", "deleted"}:
            return
        result = await self.rows.update_one(
            {
                "_id": identifier,
                "owner_id": owner,
                "state": {"$in": ["reserved", "uploading", "ready"]},
            },
            {
                "$set": {
                    "state": "cleanup",
                    "available_at": datetime.now(UTC) + timedelta(seconds=120),
                }
            },
        )
        if not result.matched_count:
            raise MessageValidationError("Attached files cannot be cancelled")

    async def downloadable(self, doc):
        """Check local fences and current message state without trusting retained metadata.

        Servers authorization remains in the application service. These owned data
        checks ensure deletion/purge denies content even while cleanup is pending.
        """
        if doc["channel_id"] is not None:
            for collection, identifier in (
                (self.db.channel_streams, doc["channel_id"]),
                (self.db.server_streams, doc["server_id"]),
            ):
                row = await collection.find_one({"_id": identifier})
                if row and row.get("deleted_at") is not None:
                    return False
            messages = self.db.messages
        else:
            messages = self.db.direct_messages
        message = await messages.find_one({"_id": doc["message_id"], "deleted_at": None})
        return message is not None and any(
            item["id"] == doc["_id"] for item in message.get("attachments", [])
        )
