"""Durable message document contracts, schemas, and domain exceptions."""

from app.modules.messages.documents import (
    ChannelHistoryDeletedPayload,
    ChannelStreamDocument,
    MessageCreatedPayload,
    MessageDocument,
    MessageEventType,
    MessageOutboxDocument,
    OutboxEventType,
    OutboxStatus,
    published_purge_after,
    require_standard_uuid,
)
from app.modules.messages.exceptions import (
    ChannelStreamFencedError,
    MessageError,
    MessageValidationError,
    SequenceAllocationError,
)
from app.modules.messages.schemas import MessageResult, SendMessageCommand

__all__ = [
    "ChannelHistoryDeletedPayload",
    "ChannelStreamDocument",
    "ChannelStreamFencedError",
    "MessageCreatedPayload",
    "MessageDocument",
    "MessageError",
    "MessageEventType",
    "MessageOutboxDocument",
    "MessageResult",
    "MessageValidationError",
    "OutboxEventType",
    "OutboxStatus",
    "SendMessageCommand",
    "SequenceAllocationError",
    "published_purge_after",
    "require_standard_uuid",
]
