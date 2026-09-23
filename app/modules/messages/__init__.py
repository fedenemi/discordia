"""Durable message document contracts, schemas, domain exceptions, and service."""

from app.modules.messages.deletion import ChannelDeletionHandler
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
    ChannelDeletionContractError,
    ChannelStreamFencedError,
    MessageError,
    MessageValidationError,
    SequenceAllocationError,
)
from app.modules.messages.outbox import OutboxProcessor, serialize_outbox_event
from app.modules.messages.repository import MessageRepository
from app.modules.messages.schemas import (
    ChannelDeletedEventEnvelope,
    ChannelDeletedNotificationPayload,
    ChannelHistoryResponse,
    MessageResult,
    SendMessageCommand,
)
from app.modules.messages.service import MessageService

__all__ = [
    "ChannelDeletedEventEnvelope",
    "ChannelDeletedNotificationPayload",
    "ChannelDeletionContractError",
    "ChannelDeletionHandler",
    "ChannelHistoryDeletedPayload",
    "ChannelHistoryResponse",
    "ChannelStreamDocument",
    "ChannelStreamFencedError",
    "MessageCreatedPayload",
    "MessageDocument",
    "MessageError",
    "MessageEventType",
    "MessageOutboxDocument",
    "MessageRepository",
    "MessageResult",
    "MessageService",
    "MessageValidationError",
    "OutboxEventType",
    "OutboxProcessor",
    "OutboxStatus",
    "SendMessageCommand",
    "SequenceAllocationError",
    "published_purge_after",
    "require_standard_uuid",
    "serialize_outbox_event",
]
