"""Authorize attachment lifecycle operations using existing messaging decisions.

Reservations do not create conversations. Uploads repeat send admission, and the
existing channel/DM send path repeats it again before transactional association.
Downloads use current view access or immutable private participants, deliberately
preserving private history after a block. Storage is never a public redirect.
"""

import asyncio
import logging
from datetime import UTC, datetime

from app.modules.attachments.repository import AttachmentNotFound, reference
from app.modules.attachments.storage import AttachmentStorage, StorageUnavailable
from app.modules.attachments.validation import validate_file
from app.modules.messages.exceptions import MessageValidationError

logger = logging.getLogger(__name__)


class AttachmentService:
    """Keep user policy outside storage and database adapters."""

    def __init__(self, repository, storage: AttachmentStorage | None, verifier, direct):
        self.repository, self.storage = repository, storage
        self.verifier, self.direct = verifier, direct

    async def authorize_send(self, user, request):
        """Use Servers scope or Users contact admission without creating an empty pair."""
        if request.channel_id is not None:
            admission = await self.verifier.resolve_view_admission(user, request.channel_id)
            if admission is None or admission.server_id is None:
                raise AttachmentNotFound
            grant = await self.verifier.resolve_send_admission(
                user, request.channel_id, admission.server_id
            )
            if grant is None or grant.server_id != admission.server_id:
                raise AttachmentNotFound
            return admission.server_id
        if (
            user == request.recipient_id
            or not await self.direct.users.allows_contact(user, request.recipient_id)
            or not await self.direct.users.exists(request.recipient_id)
        ):
            raise AttachmentNotFound
        return None

    def require_storage(self, doc=None):
        """Fail closed on missing or changed providers rather than looking in a new store."""
        if self.storage is None or (doc is not None and doc["provider"] != self.storage.provider):
            raise StorageUnavailable("Attachment storage unavailable")

    async def reserve(self, user, request):
        self.require_storage()
        server = await self.authorize_send(user, request)
        doc = await self.repository.reserve(user, request, server, self.storage.provider)
        return reference(doc)

    async def upload(self, user, identifier, data):
        """Validate before claiming; ambiguous provider results remain durable for recovery.

        A completed retry verifies reserved bytes but performs no new upload.
        Provider failures leave the uploading intention intact: the worker checks
        its known object after the lease expires, including process cancellation.
        """
        from app.modules.messages.attachment_schemas import AttachmentReservation

        doc = await self.repository.owned(identifier, user)
        self.require_storage(doc)
        request = AttachmentReservation(
            id=identifier,
            **{key: doc[key] for key in AttachmentReservation.model_fields if key != "id"},
        )
        if doc["state"] != "attached" and doc["expires_at"] <= datetime.now(UTC):
            raise MessageValidationError("Attachment reservation expired")
        await self.authorize_send(user, request)
        await asyncio.to_thread(validate_file, data, doc)
        if doc["state"] in {"ready", "attached"}:
            return reference(doc)
        doc = await self.repository.claim_upload(doc)
        await self.storage.put(doc, data)
        stored = await self.storage.get(doc)
        if stored is None:
            raise StorageUnavailable("Attachment storage unavailable")
        await asyncio.to_thread(validate_file, stored, doc)
        await self.repository.ready(doc)
        logger.info("Attachment %s uploaded to %s storage", identifier, self.storage.provider)
        return reference(doc)

    async def download(self, user, identifier):
        """Check current message state before and after fetching private original bytes.

        The second check covers deletion or permission changes during provider I/O.
        As with history, authorization is a decision at response time, not a lease
        preventing a later revocation once the response has started.
        """
        doc = await self.repository.rows.find_one({"_id": identifier, "state": "attached"})
        if doc is None:
            raise AttachmentNotFound
        self.require_storage(doc)
        await self.authorize_download(user, doc)
        data = await self.storage.get(doc)
        if data is None:
            raise AttachmentNotFound
        await asyncio.to_thread(validate_file, data, doc)
        await self.authorize_download(user, doc)
        return doc, data

    async def authorize_download(self, user, doc):
        """A retained reference alone never authorizes access after deletion or a fence."""
        if doc["channel_id"] is not None:
            if not await self.verifier.can_view_channel(user, doc["channel_id"], doc["server_id"]):
                raise AttachmentNotFound
        elif user not in {doc["owner_id"], doc["recipient_id"]}:
            raise AttachmentNotFound
        if not await self.repository.downloadable(doc):
            raise AttachmentNotFound
