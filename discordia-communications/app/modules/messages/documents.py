"""Typed document shapes for Communications-owned MongoDB collections."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Literal, NotRequired, TypedDict
from uuid import UUID, uuid4

from bson.int64 import Int64

if TYPE_CHECKING:
    from app.modules.messages.schemas import SendMessageCommand

MessageEventType = Literal["communications.message_created.v1"]
MessageMentionsCreatedEventType = Literal["communications.message_mentions_created.v1"]
ModeratorMessageDeletedEventType = Literal["communications.message_deleted_by_moderator.v1"]
HistoryDeletedEventType = Literal["communications.channel_history_deleted.v1"]
ServerHistoryDeletedEventType = Literal["communications.server_history_deleted.v1"]
DirectMessageCreatedEventType = Literal["communications.direct_message_created.v1"]
PrivateCallRingEventType = Literal[
    "communications.private_call_ringing.v1", "communications.private_call_ring_ended.v1"
]
OutboxEventType = (
    MessageEventType
    | MessageMentionsCreatedEventType
    | ModeratorMessageDeletedEventType
    | HistoryDeletedEventType
    | ServerHistoryDeletedEventType
    | DirectMessageCreatedEventType
    | PrivateCallRingEventType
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
    attachments: NotRequired[list[dict]]
    attachment_ids: NotRequired[list[UUID]]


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


class PrivateCallRingPayload(TypedDict):
    """Identify one ringing transition of a private call without call-control state.

    Ringing rows carry ``started_at`` and ``ring_deadline``; ring-ended rows carry
    ``outcome`` and ``ended_at``. Endpoint IDs, leases and the start ``request_id``
    stay in ``private_calls``; the strict outbox validator rejects them here.
    """

    call_id: UUID
    conversation_id: UUID
    caller_id: UUID
    callee_id: UUID
    started_at: NotRequired[datetime]
    ring_deadline: NotRequired[datetime]
    outcome: NotRequired[str]
    ended_at: NotRequired[datetime]


class MessageOutboxDocument(TypedDict):
    """Represent a durable publication attempt and its terminal state.

    Community events carry ``server_id`` (and channel events ``channel_id``) so
    deletion purges can find them. Direct-message and private-call events carry
    neither, which keeps private rows outside every server/channel purge and
    acknowledgement scope.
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
        | PrivateCallRingPayload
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


def build_moderator_deletion_outbox_document(
    *,
    moderation_event_id: UUID,
    message: MessageDocument,
    actor_user_id: UUID,
    deleted_at: datetime,
) -> MessageOutboxDocument:
    """Build the one stable, content-free audit fact for a foreign deletion.

    The outbox identifier is also retained on the tombstone. Broker retries can
    therefore deliver at least once without inventing a second logical action,
    while the Servers consumer deduplicates this exact identifier.
    """
    payload: ModeratorMessageDeletedPayload = {
        "server_id": message["server_id"],
        "channel_id": message["channel_id"],
        "message_id": message["_id"],
        "actor_user_id": actor_user_id,
        "target_user_id": message["author_id"],
        "deleted_at": deleted_at,
    }
    return {
        "_id": moderation_event_id,
        "server_id": message["server_id"],
        "channel_id": message["channel_id"],
        "event_type": "communications.message_deleted_by_moderator.v1",
        "payload": payload,
        "created_at": deleted_at,
        "status": "pending",
        "available_at": deleted_at,
        "lease_id": None,
        "attempt_count": 0,
        "published_at": None,
        "failed_at": None,
        "last_error_code": None,
        "purge_after": None,
    }


def build_message_document(
    message_id: UUID,
    command: SendMessageCommand,
    sequence: Int64,
    now: datetime,
) -> MessageDocument:
    return {
        "_id": message_id,
        "server_id": command.server_id,
        "channel_id": command.channel_id,
        "author_id": command.author_id,
        "client_message_id": command.client_message_id,
        "sequence": sequence,
        "content": command.content,
        "created_at": now,
        "revision": 0,
        "edited_at": None,
        "deleted_at": None,
        "mentions": [{"kind": m.kind, "target_id": m.target_id} for m in command.mentions],
    }


def build_outbox_document(
    message_id: UUID,
    command: SendMessageCommand,
    sequence: Int64,
    now: datetime,
) -> MessageOutboxDocument:
    payload: MessageCreatedPayload = {
        "server_id": command.server_id,
        "channel_id": command.channel_id,
        "message_id": message_id,
        "author_id": command.author_id,
        "sequence": sequence,
        "created_at": now,
    }
    return {
        "_id": uuid4(),
        "server_id": command.server_id,
        "channel_id": command.channel_id,
        "event_type": "communications.message_created.v1",
        "payload": payload,
        "created_at": now,
        "status": "pending",
        "available_at": now,
        "lease_id": None,
        "attempt_count": 0,
        "published_at": None,
        "failed_at": None,
        "last_error_code": None,
        "purge_after": None,
    }


def build_history_deleted_outbox_document(
    purge_event_id: UUID,
    channel_id: UUID,
    server_id: UUID,
    deletion_event_id: UUID,
    purged_at: datetime,
) -> MessageOutboxDocument:
    payload: ChannelHistoryDeletedPayload = {
        "server_id": server_id,
        "channel_id": channel_id,
        "deletion_event_id": deletion_event_id,
        "purged_at": purged_at,
    }
    return {
        "_id": purge_event_id,
        "server_id": server_id,
        "channel_id": channel_id,
        "event_type": "communications.channel_history_deleted.v1",
        "payload": payload,
        "created_at": purged_at,
        "status": "pending",
        "available_at": datetime.now(UTC),
        "lease_id": None,
        "attempt_count": 0,
        "published_at": None,
        "failed_at": None,
        "last_error_code": None,
        "purge_after": None,
    }
