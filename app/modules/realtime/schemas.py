"""Pydantic schemas for realtime WebSocket envelopes."""

from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.modules.messages.schemas import MessageResult, validate_message_content


class SubscribeCommand(BaseModel):
    """Client command to subscribe to channel events."""

    type: Literal["subscribe"]
    channel_id: UUID
    after: int | None = Field(
        default=None,
        ge=1,
        description="Sequence cursor to recover missed messages strictly after this sequence.",
    )


class SendMessageCommand(BaseModel):
    """Client command to send a message."""

    type: Literal["send_message"]
    server_id: UUID
    channel_id: UUID
    client_message_id: UUID
    content: str = Field(min_length=1, max_length=2000)

    @field_validator("content")
    @classmethod
    def validate_content_non_empty(cls, value: str) -> str:
        """Ensure content contains no null bytes and has at least one non-whitespace character."""
        return validate_message_content(value)


class EditMessageCommand(BaseModel):
    """Client command to replace the text of one existing channel message."""

    model_config = ConfigDict(extra="forbid")

    type: Literal["edit_message"]
    channel_id: UUID
    message_id: UUID
    content: str = Field(min_length=1, max_length=2000)

    @field_validator("content")
    @classmethod
    def validate_content_non_empty(cls, value: str) -> str:
        """Apply the creation text contract to edits as well."""
        return validate_message_content(value)


class DeleteMessageCommand(BaseModel):
    """Request deletion of one channel message without client-supplied authority."""

    model_config = ConfigDict(extra="forbid")

    type: Literal["delete_message"]
    channel_id: UUID
    message_id: UUID


class MessageDeleteAckEvent(BaseModel):
    """Return the durable tombstone after an initial delete or authorized retry."""

    type: Literal["message_delete_ack"] = "message_delete_ack"
    message: MessageResult

    @model_validator(mode="after")
    def validate_deleted_message(self) -> "MessageDeleteAckEvent":
        """Never acknowledge an active message as deleted."""
        if self.message.deleted_at is None:
            raise ValueError("Delete acknowledgement requires a tombstone")
        return self


class ConnectedEvent(BaseModel):
    """Server event confirming WebSocket connection readiness."""

    type: Literal["connected"] = "connected"


class SubscribedEvent(BaseModel):
    """Channel admission and durable recovery are complete."""

    type: Literal["subscribed"] = "subscribed"
    channel_id: UUID


class MessageAckEvent(BaseModel):
    """Server acknowledgement for a sent message."""

    type: Literal["message_ack"] = "message_ack"
    client_message_id: UUID
    message: MessageResult


class MessageEditAckEvent(BaseModel):
    """Confirm the current durable state of an edited message to its author."""

    type: Literal["message_edit_ack"] = "message_edit_ack"
    message: MessageResult


class ChannelMessageEvent(BaseModel):
    """Server event broadcasting a new message."""

    type: Literal["message_created"] = "message_created"
    channel_id: UUID
    message: MessageResult


class MessageUpdatedEvent(BaseModel):
    """Describe an edit at the message's original channel sequence.

    The sequence identifies the existing row; it is not a new creation cursor.
    The edit workflow publishes it; live delivery preserves the original cursor.
    """

    type: Literal["message_updated"] = "message_updated"
    channel_id: UUID
    message: MessageResult

    @model_validator(mode="after")
    def validate_updated_message(self) -> "MessageUpdatedEvent":
        """Require an edited, still active message in the update envelope."""
        if self.message.channel_id != self.channel_id:
            raise ValueError("Event channel must match message channel")
        if self.message.edited_at is None or self.message.deleted_at is not None:
            raise ValueError("Updated event requires an edited active message")
        return self


class MessageDeletedEvent(BaseModel):
    """Describe a redacted tombstone at the message's original sequence.

    The event carries no removed text. Its sequence is the creation position,
    not a new creation cursor. Recovery can replay the persisted tombstone.
    """

    type: Literal["message_deleted"] = "message_deleted"
    channel_id: UUID
    message: MessageResult

    @model_validator(mode="after")
    def validate_deleted_message(self) -> "MessageDeletedEvent":
        """Keep deletion events bound to the channel and redacted state."""
        if self.message.channel_id != self.channel_id:
            raise ValueError("Event channel must match message channel")
        if self.message.deleted_at is None:
            raise ValueError("Deleted event requires a tombstone")
        return self


class ErrorEvent(BaseModel):
    """Server event indicating an error."""

    type: Literal["error"] = "error"
    code: str
    message: str


class ChannelDeletedErrorEvent(ErrorEvent):
    """Server event notifying connected sockets that a channel was deleted."""

    code: Literal["channel_deleted"] = "channel_deleted"
    message: str = "Channel deleted"
    channel_id: UUID


class ServerSuspendedErrorEvent(ErrorEvent):
    """Server event notifying subscribed sockets that the owning server was suspended.

    Communications emits one event for each affected text subscription before
    closing the shared socket. Durable history is untouched and becomes readable
    again once Servers lifts the suspension and the client reconnects.
    """

    code: Literal["server_suspended"] = "server_suspended"
    message: str = "Server suspended"
    channel_id: UUID
    server_id: UUID


class ServerDeletedErrorEvent(ErrorEvent):
    """Notify one socket that every local resource for a server was withdrawn."""

    code: Literal["server_deleted"] = "server_deleted"
    message: str = "Server deleted"
    server_id: UUID


class MentionsUnavailableErrorEvent(ErrorEvent):
    """Server event notifying sender that mention resolution is temporarily unavailable.

    Correlates the error with the channel and client message ID while keeping
    the socket connection open for subsequent retries with the same ID.
    """

    code: Literal["mentions_unavailable"] = "mentions_unavailable"
    message: str = "Channel mentions temporarily unavailable"
    channel_id: UUID
    client_message_id: UUID
