from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from bson.binary import Binary, UuidRepresentation

from app.modules.messages.documents import published_purge_after, require_standard_uuid


def test_standard_uuid_adapter_accepts_decoded_uuid() -> None:
    value = uuid4()

    assert require_standard_uuid(value, field="message_id") == value


@pytest.mark.parametrize(
    "value",
    [
        Binary.from_uuid(uuid4(), UuidRepresentation.PYTHON_LEGACY),
        Binary.from_uuid(uuid4(), UuidRepresentation.JAVA_LEGACY),
        "not-a-uuid",
    ],
)
def test_standard_uuid_adapter_rejects_nonstandard_or_undecoded_values(value: object) -> None:
    with pytest.raises(ValueError, match="message_id must be a standard UUID"):
        require_standard_uuid(value, field="message_id")


def test_published_outbox_retention_is_seven_days() -> None:
    published_at = datetime(2026, 9, 6, tzinfo=UTC)

    assert published_purge_after(published_at) == published_at + timedelta(days=7)


def test_published_outbox_retention_rejects_naive_dates() -> None:
    with pytest.raises(ValueError, match="timezone-aware"):
        published_purge_after(datetime(2026, 9, 6))
