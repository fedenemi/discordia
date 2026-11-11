"""Validate the untrusted attachment reservation boundary."""

from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.modules.messages.attachment_schemas import MAX_ATTACHMENT_BYTES, AttachmentReservation


def reservation(**changes):
    payload = {
        "id": uuid4(),
        "client_message_id": uuid4(),
        "channel_id": uuid4(),
        "filename": "document.pdf",
        "content_type": "application/pdf",
        "size": MAX_ATTACHMENT_BYTES,
        "sha256": "a" * 64,
    }
    return AttachmentReservation.model_validate(payload | changes)


def test_accepts_maximum_size_and_one_destination():
    assert reservation().size == MAX_ATTACHMENT_BYTES
    assert reservation(channel_id=None, recipient_id=uuid4()).recipient_id is not None


@pytest.mark.parametrize(
    "changes",
    [
        {"size": MAX_ATTACHMENT_BYTES + 1},
        {"size": 0},
        {"content_type": "application/zip"},
        {"filename": "../document.pdf"},
        {"filename": "document\r\n.pdf"},
        {"sha256": "A" * 64},
        {"channel_id": None},
        {"recipient_id": uuid4()},
    ],
)
def test_rejects_invalid_metadata(changes):
    with pytest.raises(ValidationError):
        reservation(**changes)
