"""Pydantic schemas for realtime WebSocket envelopes."""

import re
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field, field_validator

from app.modules.messages.schemas import MessageResult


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
        if "\x00" in value:
            raise ValueError("Message content cannot contain null bytes")
        if not re.search(r"\S", value):
            raise ValueError("Message content cannot be empty or consist only of whitespace")
        return value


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


class ChannelMessageEvent(BaseModel):
    """Server event broadcasting a new message."""

    type: Literal["message_created"] = "message_created"
    channel_id: UUID
    message: MessageResult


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
