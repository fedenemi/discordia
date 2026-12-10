"""Pydantic schemas for message commands and results."""

import re
from datetime import UTC, datetime
from typing import Literal, Self
from uuid import UUID

from pydantic import (
    AliasChoices,
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    field_validator,
    model_validator,
)

from app.modules.messages.attachment_schemas import (
    AttachmentMessageInput,
    AttachmentReference,
    validate_edit_text,
)
from app.modules.messages.mentions import MentionRecipients
from app.modules.messages.reaction_schemas import ReactionSummary

MAX_SIGNED_INT64 = 9_223_372_036_854_775_807


def validate_message_content(value: str) -> str:
    """Apply the same text rules to message creation and later edits."""
    if "\x00" in value:
        raise ValueError("Message content cannot contain null bytes")
    if not re.search(r"\S", value):
        raise ValueError("Message content cannot be empty or consist only of whitespace")
    return value


def _parse_canonical_uuid(value: object) -> UUID:
    """Accept only the lowercase, hyphenated UUID spelling used by service contracts.

    Parsing a UUID alone accepts alternate textual forms that would make echoed
    identifiers disagree byte-for-byte with Notifications' canonical request values.
    Rejecting non-strings and noncanonical spellings keeps that internal contract stable.
    """
    if not isinstance(value, str):
        raise ValueError("identifier must be a canonical UUID")
    try:
        identifier = UUID(value)
    except (ValueError, AttributeError, TypeError):
        raise ValueError("identifier must be a canonical UUID") from None
    if str(identifier) != value:
        raise ValueError("identifier must be a canonical UUID")
    return identifier


def _positive_int64_decimal(value: str) -> str:
    """Require canonical positive decimal text within MongoDB's signed Int64 range.

    Sequences cross service boundaries as strings so Java and Python never lose
    precision through JSON number conversion; both the Notifications validation
    request and the direct-message event share this single bound.
    """
    if len(value) > 19 or not re.fullmatch(r"[1-9][0-9]*", value):
        raise ValueError("sequence must be a positive signed 64-bit decimal string")
    if int(value) > MAX_SIGNED_INT64:
        raise ValueError("sequence must be a positive signed 64-bit decimal string")
    return value


class CommittedChannelSequenceValidationRequest(BaseModel):
    """Validate the exact identifiers and decimal sequence sent by Notifications.

    The decimal string is preserved on the wire so Java and Python do not lose
    precision through JSON number conversion. It must fit MongoDB's positive signed
    64-bit sequence storage, and canonical UUID strings let a success echo the exact
    scoped request without normalization ambiguity.
    """

    model_config = ConfigDict(frozen=True, extra="forbid")

    server_id: UUID
    channel_id: UUID
    sequence: str = Field(strict=True)

    @field_validator("server_id", "channel_id", mode="before")
    @classmethod
    def validate_canonical_identifier(cls, value: object) -> UUID:
        """Reject alternate UUID encodings at the untrusted HTTP boundary."""
        return _parse_canonical_uuid(value)

    @field_validator("sequence")
    @classmethod
    def validate_positive_int64_decimal(cls, value: str) -> str:
        """Require canonical positive decimal text within MongoDB's signed Int64 range."""
        return _positive_int64_decimal(value)


class CommittedChannelSequenceValidationResponse(BaseModel):
    """Return only the identifiers and sequence whose durable existence was checked."""

    model_config = ConfigDict(frozen=True)

    committed: Literal[True] = True
    server_id: UUID
    channel_id: UUID
    sequence: str


class MessageMentionResult(BaseModel):
    """Represent one approved mention in message payloads."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    kind: Literal["user", "role", "everyone"]
    target_id: UUID | None = None

    @model_validator(mode="after")
    def validate_target_id(self) -> Self:
        """Enforce identifier constraints based on target kind."""
        if self.kind in ("user", "role") and self.target_id is None:
            raise ValueError(f"target_id is required for {self.kind} mentions")
        if self.kind == "everyone" and self.target_id is not None:
            raise ValueError("target_id must be null for everyone mentions")
        return self


class MessageReportTargetDecisionRequest(BaseModel):
    """Identify one exact server message without accepting caller-owned identity."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    server_id: UUID
    channel_id: UUID
    message_id: UUID

    @field_validator("server_id", "channel_id", "message_id", mode="before")
    @classmethod
    def validate_canonical_identifier(cls, value: object) -> UUID:
        """Require the canonical spelling echoed by the internal service contract."""
        return _parse_canonical_uuid(value)


class MessageReportTargetDecisionResponse(BaseModel):
    """Expose stable report metadata without reading or serializing message content."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    server_id: UUID
    channel_id: UUID
    message_id: UUID
    author_user_id: UUID
    message_created_at: AwareDatetime


class SendMessageCommand(AttachmentMessageInput):
    """Command payload to validate and persist a channel text message."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    server_id: UUID
    channel_id: UUID
    author_id: UUID
    client_message_id: UUID
    mentions: list[MessageMentionResult] = Field(default_factory=list)
    recipients: MentionRecipients = Field(default_factory=list)


class EditMessageCommand(BaseModel):
    """Carry an authenticated author's requested text change to persistence."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    channel_id: UUID
    message_id: UUID
    author_id: UUID
    content: str = Field(max_length=2000)

    @field_validator("content")
    @classmethod
    def validate_content_non_empty(cls, value: str) -> str:
        """Keep edited text subject to the original message content rules."""
        return validate_edit_text(value)


class DeleteMessageCommand(BaseModel):
    """Delete one message using identity supplied by the authenticated connection."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    channel_id: UUID
    message_id: UUID
    requester_id: UUID


class MessageResult(BaseModel):
    """Expose the current message state while preserving its creation position.

    Legacy rows lack mutation dates and read as active. A deleted row has no text,
    but remains visible to reconnect recovery so clients can advance their
    creation-sequence cursor without displaying the removed content.
    """

    model_config = ConfigDict(frozen=True, from_attributes=True, populate_by_name=True)

    id: UUID = Field(validation_alias=AliasChoices("id", "_id"))
    server_id: UUID
    channel_id: UUID
    author_id: UUID
    client_message_id: UUID
    sequence: int = Field(ge=1)
    content: str | None
    created_at: datetime
    reactions_revision: int = Field(default=0, ge=0)
    revision: int = Field(default=0, ge=0)
    edited_at: datetime | None = None
    deleted_at: datetime | None = None
    mentions: list[MessageMentionResult] = Field(default_factory=list)
    attachments: list[AttachmentReference] = Field(default_factory=list)

    @model_validator(mode="after")
    def validate_deletion_state(self) -> "MessageResult":
        """Reject states that expose deleted text or erase active text."""
        if (self.content is None) != (self.deleted_at is not None):
            raise ValueError("Deleted messages must have no content; active messages need content")
        if (self.edited_at is not None or self.deleted_at is not None) and self.revision == 0:
            raise ValueError("Mutated messages require a positive revision")
        if self.deleted_at is None and self.edited_at is None and self.revision != 0:
            raise ValueError("Unedited messages require revision zero")
        if self.deleted_at is not None and (self.mentions or self.attachments):
            raise ValueError("Deleted messages must have empty mentions")
        return self


class HistoryMessageResult(MessageResult):
    """Add recipient-specific reaction summaries only at the HTTP history boundary."""

    reactions: list[ReactionSummary] = Field(default_factory=list)


class ChannelHistoryResponse(BaseModel):
    """Paginated chronological channel message history."""

    model_config = ConfigDict(frozen=True)

    items: list[HistoryMessageResult]
    has_more: bool
    next_cursor: int | None = None


class MessageCreatedNotificationPayload(BaseModel):
    """Describe the metadata-only message-created payload for external notifications."""

    model_config = ConfigDict(frozen=True)

    server_id: UUID
    channel_id: UUID
    message_id: UUID
    author_id: UUID
    sequence: str
    created_at: datetime


class MessageMentionsCreatedNotificationPayload(BaseModel):
    """Describe the metadata-only message-mentions-created payload for external notifications."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    server_id: UUID
    channel_id: UUID
    message_id: UUID
    sequence: str
    recipients: MentionRecipients = Field(min_length=1)


class ModeratorMessageDeletedNotificationPayload(BaseModel):
    """Carry the exact content-free audit fact accepted by Servers.

    The actor and target are authoritative message identities captured by the
    deletion transaction. Rejecting self-deletion here prevents a corrupt outbox
    row from turning an author's ordinary deletion into a moderation record.
    """

    model_config = ConfigDict(frozen=True, extra="forbid")

    server_id: UUID
    channel_id: UUID
    message_id: UUID
    actor_user_id: UUID
    target_user_id: UUID
    deleted_at: AwareDatetime

    @model_validator(mode="after")
    def validate_foreign_message_deletion(self) -> "ModeratorMessageDeletedNotificationPayload":
        """Require distinct actor and target identities for a moderation fact."""
        if self.actor_user_id == self.target_user_id:
            raise ValueError("Moderator deletion actor and target must differ")
        return self


class DirectMessageCreatedNotificationPayload(BaseModel):
    """Carry the exact content-free direct-message fact consumed by Notifications push.

    The wire shape is fixed by the cross-service push-notifications v1 contract.
    It deliberately omits text, the retry digest and the client attempt ID: the
    event leaves the private-message boundary through the broker, and anyone who
    can read the queue must not learn what was written or replay a send attempt.
    Notifications decides delivery from the recipient's current push policy, so
    this payload grants nothing by itself. Rejecting equal participants and
    out-of-range sequences turns a corrupt outbox row into a permanent publication
    failure instead of a malformed event that the consumer would dead-letter.
    """

    model_config = ConfigDict(frozen=True, extra="forbid")

    conversation_id: UUID
    message_id: UUID
    author_id: UUID
    recipient_id: UUID
    sequence: str = Field(strict=True)
    created_at: AwareDatetime

    @field_validator("sequence")
    @classmethod
    def validate_positive_int64_decimal(cls, value: str) -> str:
        """Keep the conversation position exact across JSON consumers."""
        return _positive_int64_decimal(value)

    @model_validator(mode="after")
    def validate_distinct_participants(self) -> "DirectMessageCreatedNotificationPayload":
        """Private conversations always have two different participants."""
        if self.author_id == self.recipient_id:
            raise ValueError("Direct message author and recipient must differ")
        return self


# How ringing stopped. ``answered`` is the only outcome that leaves the call alive;
# ``hung_up`` is absent because it only ever ends a call that was already answered.
PrivateCallRingOutcome = Literal[
    "answered", "rejected", "cancelled", "no_answer", "disconnected", "transport_unavailable"
]


class PrivateCallRingNotificationPayload(BaseModel):
    """Share the identifiers of both ringing events published for Notifications push.

    The wire shape is fixed by the cross-service push-notifications v1 contract.
    These events leave the call boundary through the broker, so they carry only
    who is calling whom in which conversation. Endpoint IDs, leases, the start
    ``request_id`` and negotiation data stay in ``private_calls``: anyone able to
    read the queue must not learn socket identities or be able to replay a start.
    The payload grants nothing by itself. Notifications decides delivery from the
    callee's current push switch and devices, and accepting or rejecting the call
    still requires an authenticated socket checked by ``PrivateCalls``. It lives
    with the other outbox payloads rather than the call socket schemas because the
    outbox publisher, not the socket protocol, is its only producer.
    """

    model_config = ConfigDict(frozen=True, extra="forbid")

    call_id: UUID
    conversation_id: UUID
    caller_id: UUID
    callee_id: UUID

    @model_validator(mode="after")
    def validate_distinct_participants(self) -> "PrivateCallRingNotificationPayload":
        """Turn a corrupt outbox row into a publication failure, not a malformed event."""
        if self.caller_id == self.callee_id:
            raise ValueError("Private-call caller and callee must differ")
        return self


class PrivateCallRingingNotificationPayload(PrivateCallRingNotificationPayload):
    """Announce that a newly created call rings until ``ring_deadline``.

    Notifications never sends a ringing notice after the deadline, which is why
    the deadline travels with the fact instead of being recomputed by the consumer.
    """

    started_at: AwareDatetime
    ring_deadline: AwareDatetime

    @model_validator(mode="after")
    def validate_deadline(self) -> "PrivateCallRingingNotificationPayload":
        if self.ring_deadline <= self.started_at:
            raise ValueError("Private-call ring deadline must follow its start")
        return self


class PrivateCallRingEndedNotificationPayload(PrivateCallRingNotificationPayload):
    """Announce that ringing stopped, so the callee's other devices stop ringing too."""

    outcome: PrivateCallRingOutcome
    ended_at: AwareDatetime


class ChannelHistoryDeletedNotificationPayload(BaseModel):
    """Describe the channel history deletion payload for external notifications."""

    model_config = ConfigDict(frozen=True)

    server_id: UUID
    channel_id: UUID
    deletion_event_id: UUID
    purged_at: datetime


class ServerHistoryDeletedNotificationPayload(BaseModel):
    """Describe completion of all Communications-owned data removal for a server."""

    model_config = ConfigDict(frozen=True)

    server_id: UUID
    deletion_event_id: UUID
    purged_at: datetime


class EventEnvelope[PayloadT](BaseModel):
    """Transport envelope shared by notification-domain events."""

    model_config = ConfigDict(frozen=True)

    id: UUID
    type: str
    occurred_at: datetime
    payload: PayloadT


class ChannelDeletedNotificationPayload(BaseModel):
    """Describe the incoming channel deletion payload from Servers."""

    model_config = ConfigDict(frozen=True, extra="ignore")

    channel_id: UUID
    server_id: UUID
    channel_name: str
    channel_kind: Literal["text", "voice"]
    access_version: int = Field(gt=0)
    requested_by_user_id: UUID
    requested_at: datetime

    @field_validator("requested_at")
    @classmethod
    def validate_requested_at(cls, value: datetime) -> datetime:
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError("requested_at must be timezone-aware")
        return value.astimezone(UTC)


class ChannelDeletedEventEnvelope(BaseModel):
    """Event envelope for servers.channel_deleted.v1."""

    model_config = ConfigDict(frozen=True, extra="ignore")

    id: UUID
    type: Literal["servers.channel_deleted.v1"] = "servers.channel_deleted.v1"
    occurred_at: datetime
    payload: ChannelDeletedNotificationPayload

    @field_validator("occurred_at")
    @classmethod
    def validate_occurred_at(cls, value: datetime) -> datetime:
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError("occurred_at must be timezone-aware")
        return value.astimezone(UTC)


class ServerDeletedNotificationPayload(BaseModel):
    """Describe the terminal server deletion request emitted by Servers."""

    model_config = ConfigDict(frozen=True, extra="ignore")

    server_id: UUID
    access_version: int = Field(gt=0)
    requested_by_user_id: UUID
    requested_at: datetime

    @field_validator("requested_at")
    @classmethod
    def validate_requested_at(cls, value: datetime) -> datetime:
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError("requested_at must be timezone-aware")
        return value.astimezone(UTC)


class ServerDeletedEventEnvelope(BaseModel):
    """Event envelope for servers.server_deleted.v1."""

    model_config = ConfigDict(frozen=True, extra="ignore")

    id: UUID
    type: Literal["servers.server_deleted.v1"] = "servers.server_deleted.v1"
    occurred_at: datetime
    payload: ServerDeletedNotificationPayload

    @field_validator("occurred_at")
    @classmethod
    def validate_occurred_at(cls, value: datetime) -> datetime:
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError("occurred_at must be timezone-aware")
        return value.astimezone(UTC)
