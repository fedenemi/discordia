"""Recover uncertain uploads and delete retired objects with shared MongoDB leases.

Every instance may run this bounded poller. Conditional leases prevent ordinary
concurrent work; lease IDs fence late completion after takeover. Deletes are
idempotent because a process can die after provider success and before recording
it. Expiration is explicit rather than TTL: deleting metadata first would leak bytes.
"""

import asyncio
import logging
from contextlib import suppress
from datetime import UTC, datetime, timedelta
from uuid import uuid4

from pymongo import ReturnDocument
from pymongo.errors import PyMongoError

from app.modules.attachments.storage import AttachmentStorage, StorageUnavailable
from app.modules.attachments.validation import validate_file
from app.modules.messages.exceptions import MessageValidationError

logger = logging.getLogger(__name__)


class AttachmentCleanup:
    """Own one process task; all durable progress and retry deadlines live in MongoDB."""

    def __init__(self, repository, storage: AttachmentStorage | None):
        self.repository, self.storage = repository, storage
        self.task = None

    def start(self):
        if self.storage is not None:
            self.task = asyncio.create_task(self.run())

    async def stop(self):
        """Cancel before closing shared provider and database clients."""
        if self.task is not None:
            self.task.cancel()
            with suppress(asyncio.CancelledError):
                await self.task

    async def run(self):
        """Keep transient dependency failures local; never log provider exception strings."""
        while True:
            try:
                for _ in range(50):
                    if not await self.process_one():
                        break
            except (PyMongoError, StorageUnavailable, MessageValidationError):
                logger.warning("Attachment lifecycle batch temporarily unavailable")
            await asyncio.sleep(2)

    async def process_one(self):
        """Lease lifecycle work without stealing live uploads or discarding uncertain ones.

        Provider outages preserve the current state and defer its lease so another
        worker can retry recovery. Only confirmed invalid bytes enter cleanup;
        cancellation and expiry retain their existing deletion paths.
        """
        now = datetime.now(UTC)
        doc = await self.repository.rows.find_one_and_update(
            {
                "provider": self.storage.provider,
                "lease_until": {"$lte": now},
                "$or": [
                    {"state": "cleanup", "available_at": {"$lte": now}},
                    {"state": {"$in": ["reserved", "ready"]}, "expires_at": {"$lte": now}},
                    {"state": "uploading"},
                ],
            },
            {
                "$set": {"lease_id": uuid4(), "lease_until": now + timedelta(seconds=120)},
                "$inc": {"attempts": 1},
            },
            return_document=ReturnDocument.AFTER,
        )
        if doc is None:
            return False
        predicate = {"_id": doc["_id"], "lease_id": doc["lease_id"], "state": doc["state"]}
        try:
            state = await self.recover_or_delete(doc)
            await self.repository.rows.update_one(
                predicate,
                {"$set": {"state": state, "lease_id": None, "lease_until": now}},
            )
        except (StorageUnavailable, MessageValidationError) as exc:
            delay = min(3600, 2 ** min(doc["attempts"], 12))
            retry_at = datetime.now(UTC) + timedelta(seconds=delay)
            await self.repository.rows.update_one(
                predicate,
                {
                    "$set": {
                        "state": doc["state"] if isinstance(exc, StorageUnavailable) else "cleanup",
                        "lease_id": None,
                        "lease_until": retry_at,
                        "available_at": retry_at,
                    }
                },
            )
        return True

    async def recover_or_delete(self, doc):
        """Resolve a missing upload response using its durable reference and exact digest.

        Only an unexpired uploading row may become ready again. Cleanup states
        never resurrect; a cancelled or deleted message therefore cannot regain files.
        """
        if doc["state"] == "uploading" and doc["expires_at"] > datetime.now(UTC):
            data = await self.storage.get(doc)
            if data is None:
                return "reserved"
            await asyncio.to_thread(validate_file, data, doc)
            return "ready"
        await self.storage.delete(doc)
        return "deleted"
