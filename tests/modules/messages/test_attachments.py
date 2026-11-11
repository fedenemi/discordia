"""Verify bounded content validation and private storage contracts without a provider."""

import hashlib
from io import BytesIO
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import httpx
import pytest
from PIL import Image
from pydantic import ValidationError
from pypdf import PdfWriter

from app.modules.attachments.cleanup import AttachmentCleanup
from app.modules.attachments.repository import AttachmentNotFound, associate
from app.modules.attachments.service import AttachmentService
from app.modules.attachments.storage import (
    CloudinaryStorage,
    LocalStorage,
    StorageSettings,
    StorageUnavailable,
)
from app.modules.attachments.validation import validate_file
from app.modules.messages.attachment_schemas import MAX_ATTACHMENT_BYTES, AttachmentMessageInput
from app.modules.messages.exceptions import MessageValidationError


def file_bytes(mime):
    output = BytesIO()
    if mime == "application/pdf":
        writer = PdfWriter()
        writer.add_blank_page(width=72, height=72)
        writer.write(output)
    else:
        Image.new("RGB", (2, 2), "red").save(
            output,
            format={
                "image/jpeg": "JPEG",
                "image/png": "PNG",
                "image/webp": "WEBP",
            }[mime],
        )
    return output.getvalue()


def metadata(data, mime="application/pdf"):
    return {"size": len(data), "sha256": hashlib.sha256(data).hexdigest(), "content_type": mime}


@pytest.mark.parametrize("mime", ["image/jpeg", "image/png", "image/webp", "application/pdf"])
def test_decoded_formats(mime):
    data = file_bytes(mime)
    validate_file(data, metadata(data, mime))
    with pytest.raises(MessageValidationError):
        validate_file(data, metadata(data, "image/jpeg" if mime != "image/jpeg" else "image/png"))


@pytest.mark.parametrize("data", [b"", b"%PDF-1.7\ncorrupt", b"\x89PNG\r\n\x1a\n"])
def test_corrupt_files(data):
    with pytest.raises(MessageValidationError):
        validate_file(data, metadata(data))


def test_exact_limit_and_hash():
    data = file_bytes("application/pdf")
    data += b" " * (MAX_ATTACHMENT_BYTES - len(data))
    validate_file(data, metadata(data))
    with pytest.raises(MessageValidationError):
        validate_file(data + b" ", metadata(data + b" "))
    with pytest.raises(MessageValidationError):
        validate_file(data, {**metadata(data), "sha256": "a" * 64})


def test_zero_five_six_and_duplicate_attachments():
    assert AttachmentMessageInput(content="text").attachment_ids == []
    assert AttachmentMessageInput(attachment_ids=[uuid4() for _ in range(5)]).content == ""
    for ids in ([], [uuid4() for _ in range(6)], [uuid4()] * 2):
        with pytest.raises(ValidationError):
            AttachmentMessageInput(attachment_ids=ids)


def test_storage_configuration_groups():
    for settings in (StorageSettings(cloud_name="cloud"), StorageSettings(upload_url="http://cdn")):
        with pytest.raises(ValueError):
            settings.validate_environment("development")
    local = StorageSettings(upload_url="http://cdn", upload_credential="private")
    local.validate_environment("development")
    with pytest.raises(ValueError):
        local.validate_environment("production")


async def test_association_uses_owned_destination_attempt_and_live_predicates():
    db = MagicMock()
    db.message_attachments.find_one_and_update = AsyncMock(return_value=None)
    command = MagicMock(
        attachment_ids=[uuid4()], channel_id=uuid4(), recipient_id=None, client_message_id=uuid4()
    )
    owner, session = uuid4(), object()
    with pytest.raises(MessageValidationError):
        await associate(db, session, command, owner, uuid4())
    query = db.message_attachments.find_one_and_update.call_args.args[0]
    assert query["owner_id"] == owner
    assert query["channel_id"] == command.channel_id
    assert query["client_message_id"] == command.client_message_id
    assert query["state"] == "ready" and "$gt" in query["expires_at"]
    assert db.message_attachments.find_one_and_update.call_args.kwargs["session"] is session


async def test_foreign_dm_download_never_reads_provider():
    doc = {
        "_id": uuid4(),
        "owner_id": uuid4(),
        "recipient_id": uuid4(),
        "channel_id": None,
        "message_id": uuid4(),
        "provider": "local",
    }
    repository = MagicMock()
    repository.rows.find_one = AsyncMock(return_value=doc)
    storage = MagicMock(provider="local", get=AsyncMock())
    service = AttachmentService(repository, storage, None, None)
    with pytest.raises(AttachmentNotFound):
        await service.download(uuid4(), doc["_id"])
    storage.get.assert_not_awaited()


async def test_uncertain_upload_is_recovered_without_reupload():
    data = file_bytes("application/pdf")
    from datetime import UTC, datetime, timedelta

    doc = {
        **metadata(data),
        "state": "uploading",
        "expires_at": datetime.now(UTC) + timedelta(hours=1),
    }
    storage = MagicMock(get=AsyncMock(return_value=data), put=AsyncMock(), delete=AsyncMock())
    worker = AttachmentCleanup(None, storage)
    assert await worker.recover_or_delete(doc) == "ready"
    storage.put.assert_not_awaited()
    doc["state"] = "cleanup"
    assert await worker.recover_or_delete(doc) == "deleted"
    storage.delete.assert_awaited_once()


@pytest.mark.parametrize("recovered", ["valid", "missing", "invalid"])
async def test_recovery_retries_provider_outage_before_deciding_file_lifecycle(recovered):
    from datetime import UTC, datetime, timedelta

    data = file_bytes("application/pdf")
    doc = {
        **metadata(data),
        "_id": uuid4(),
        "lease_id": uuid4(),
        "state": "uploading",
        "expires_at": datetime.now(UTC) + timedelta(hours=1),
        "attempts": 1,
    }
    rows = MagicMock(find_one_and_update=AsyncMock(return_value=doc), update_one=AsyncMock())
    storage = MagicMock(
        provider="local",
        get=AsyncMock(
            side_effect=[
                StorageUnavailable(),
                {"valid": data, "missing": None, "invalid": b"corrupt"}[recovered],
            ]
        ),
        put=AsyncMock(),
        delete=AsyncMock(),
    )
    worker = AttachmentCleanup(MagicMock(rows=rows), storage)
    before = datetime.now(UTC)
    assert await worker.process_one()
    changes = rows.update_one.call_args.args[1]["$set"]
    assert changes["state"] == "uploading"
    assert changes["lease_id"] is None
    assert changes["lease_until"] > before
    storage.delete.assert_not_awaited()

    doc.update(changes)
    doc["lease_id"] = uuid4()
    assert await worker.process_one()
    assert (
        rows.update_one.call_args.args[1]["$set"]["state"]
        == {"valid": "ready", "missing": "reserved", "invalid": "cleanup"}[recovered]
    )
    assert storage.get.await_count == 2
    storage.put.assert_not_awaited()
    storage.delete.assert_not_awaited()


async def test_local_private_requests_and_pdf_cloudinary_identity():
    requests = []

    def handle(request):
        requests.append(request)
        return httpx.Response(204 if request.method == "DELETE" else 200, content=b"pdf")

    settings = StorageSettings(upload_url="http://cdn", upload_credential="private")
    doc = {"object_id": f"attachment-{uuid4()}.pdf", "content_type": "application/pdf"}
    async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
        local = LocalStorage(settings, client)
        await local.put(doc, b"pdf")
        assert await local.get(doc) == b"pdf"
        await local.delete(doc)
        cloud = CloudinaryStorage(
            StorageSettings(cloud_name="test", api_key="key", api_secret="secret"), client
        )
        assert cloud.identity(doc) == {
            "public_id": doc["object_id"],
            "resource_type": "raw",
            "type": "authenticated",
        }
    assert all(
        request.headers["X-Discordia-Cdn-Authorization"] == "private" for request in requests
    )
    assert all("/private/attachments/" in request.url.path for request in requests)
