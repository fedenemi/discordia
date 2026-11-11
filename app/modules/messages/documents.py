"""Typed document shapes for Communications-owned MongoDB collections."""

from datetime import datetime, timedelta
from typing import Literal, NotRequired, TypedDict
from uuid import UUID

from bson.int64 import Int64

MessageEventType = Literal["communications.message_created.v1"]
MessageMentionsCreatedEventType = Literal["communications.message_mentions_created.v1"]
ModeratorMessageDeletedEventType = Literal["communications.message_deleted_by_moderator.v1"]
HistoryDeletedEventType = Literal["communications.channel_history_deleted.v1"]
ServerHistoryDeletedEventType = Literal["communications.server_history_deleted.v1"]
DirectMessageCreatedEventType = Literal["communications.direct_message_created.v1"]
OutboxEventType = (
    MessageEventType
    | MessageMentionsCreatedEventType
    | ModeratorMessageDeletedEventType
    | HistoryDeletedEventType
    | ServerHistoryDeletedEventType
    | DirectMessageCreatedEventType
)
OutboxStatus = Literal["pending", "published", "failed"]
PUBLISHED_OUTBOX_RETENTION = timedelta(days=7)


class ChannelStreamDocument(TypedDict):
    """Represent a channel-local sequence counter and terminal deletion fence."""

    _id: UUID
    server_id: UUID
    last_sequence: Int64
    last_message_at: datetime | None
    created_at: datetime
    deleted_at: datetime | None
    deletion_event_id: UUID | None
    history_purged_at: datetime | None
    purge_event_id: UUID | None


class ServerStreamDocument(TypedDict):
    """Serialize sends against a terminal server-deletion fence."""

    _id: UUID
    write_guard: UUID
    last_message_at: datetime | None
    created_at: datetime
    deleted_at: datetime | None
    deletion_event_id: UUID | None
    history_purged_at: datetime | None
    purge_event_id: UUID | None


class MessageMentionDocument(TypedDict):
    """Represent one approved mention stored on a message document."""

    kind: Literal["user", "role", "everyone"]
    target_id: UUID | None


class MessageDocument(TypedDict):
    """Keep a message's identity and sequence through edits and redaction.

    Older documents omit the mutation dates. A deletion removes the text but keeps
    the row so channel history still has a contiguous creation sequence.
    """

    _id: UUID
    server_id: UUID
    channel_id: UUID
    author_id: UUID
    client_message_id: UUID
    sequence: Int64
    content: str | None
    created_at: datetime
    reactions_revision: NotRequired[int]
    revision: NotRequired[int]
    edited_at: NotRequired[datetime | None]
    deleted_at: NotRequired[datetime | None]
    deleted_by_user_id: NotRequired[UUID]
    moderation_event_id: NotRequired[UUID]
    mentions: NotRequired[list[MessageMentionDocument]]


class MessageCreatedPayload(TypedDict):
    """Describe the metadata-only message-created event payload."""

    server_id: UUID
    channel_id: UUID
    message_id: UUID
    author_id: UUID
    sequence: Int64
    created_at: datetime


class MentionRecipientDocument(TypedDict):
    """BSON identity pair preserved from the Servers authorization snapshot."""

    user_id: UUID
    membership_id: UUID


class MessageMentionsCreatedPayload(TypedDict):
    """Describe the metadata-only message-mentions-created event payload."""

    server_id: UUID
    channel_id: UUID
    message_id: UUID
    sequence: str
    recipients: list[MentionRecipientDocument]


class ChannelHistoryDeletedPayload(TypedDict):
    """Describe the channel-history deletion acknowledgement payload."""

    server_id: UUID
    channel_id: UUID
    deletion_event_id: UUID
    purged_at: datetime


class ModeratorMessageDeletedPayload(TypedDict):
    """Describe one committed foreign-message deletion without message content."""

    server_id: UUID
    channel_id: UUID
    message_id: UUID
    actor_user_id: UUID
    target_user_id: UUID
    deleted_at: datetime


class ServerHistoryDeletedPayload(TypedDict):
    """Describe the server-history deletion acknowledgement payload."""

    server_id: UUID
    deletion_event_id: UUID
    purged_at: datetime


class DirectMessageCreatedPayload(TypedDict):
    """Identify one newly committed private message without its private content.

    Notifications needs only the recipient for policy and device lookup, plus the
    conversation, author and message IDs it places in its content-free notice. Text,
    the retry digest and the client attempt ID stay in ``direct_messages``; the
    strict outbox validator rejects them here as well.
    """

    conversation_id: UUID
    message_id: UUID
    author_id: UUID
    recipient_id: UUID
    sequence: str
    created_at: datetime


class MessageOutboxDocument(TypedDict):
    """Represent a durable publication attempt and its terminal state.

    Community events carry ``server_id`` (and channel events ``channel_id``) so
    deletion purges can find them. Direct-message events carry neither, which keeps
    private rows outside every server/channel purge and acknowledgement scope.
    """

    _id: UUID
    server_id: NotRequired[UUID]
    channel_id: NotRequired[UUID]
    event_type: OutboxEventType
    payload: (
        MessageCreatedPayload
        | MessageMentionsCreatedPayload
        | ModeratorMessageDeletedPayload
        | ChannelHistoryDeletedPayload
        | ServerHistoryDeletedPayload
        | DirectMessageCreatedPayload
    )
    created_at: datetime
    status: OutboxStatus
    available_at: datetime
    lease_id: UUID | None
    attempt_count: int
    published_at: datetime | None
    failed_at: datetime | None
    last_error_code: str | None
    purge_after: datetime | None


def require_standard_uuid(value: object, *, field: str) -> UUID:
    """Reject values that did not decode from standard BSON UUID subtype 4."""
    if not isinstance(value, UUID):
        raise ValueError(f"{field} must be a standard UUID")
    return value


def published_purge_after(published_at: datetime) -> datetime:
    """Return the approved retention deadline for a published outbox document."""
    if published_at.tzinfo is None or published_at.utcoffset() is None:
        raise ValueError("published_at must be timezone-aware")
    return published_at + PUBLISHED_OUTBOX_RETENTION
