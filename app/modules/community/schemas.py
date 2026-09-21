"""Request and response schemas for server creation and related operations."""

from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, Field, field_validator


class CreateServerRequest(BaseModel):
    """Client payload for creating a new community server.

    The ``request_id`` is a client-generated UUID used for retry idempotency. A later
    retry by the same user returns the previously created server, and database
    uniqueness prevents duplicate roots. The current service does not translate a
    simultaneous insert conflict into that replay response.
    """

    name: str = Field(min_length=1, max_length=100)
    icon_url: str | None = Field(default=None, max_length=2048)
    request_id: UUID

    @field_validator("name")
    @classmethod
    def name_must_be_non_blank_after_strip(cls, value: str) -> str:
        """Store one printable trimmed name that also satisfies the database invariant."""
        if "\x00" in value:
            raise ValueError("Server name must not contain null bytes")
        stripped = value.strip()
        if not stripped:
            raise ValueError("Server name must not be blank")
        if not all(c.isprintable() for c in stripped) or any(c in "\r\n\t" for c in stripped):
            raise ValueError(
                "Server name must only contain printable characters and no line breaks"
            )
        return stripped

    @field_validator("icon_url")
    @classmethod
    def icon_url_must_look_like_a_url(cls, value: str | None) -> str | None:
        """Normalize absence and reject values outside the supported HTTP(S) shape."""
        if value is None:
            return None
        if "\x00" in value:
            raise ValueError("Icon URL must not contain null bytes")
        stripped = value.strip()
        if not stripped:
            return None
        if not stripped.startswith(("https://", "http://")):
            raise ValueError("Icon URL must start with https:// or http://")
        return stripped


class ChannelResponse(BaseModel):
    """Public representation of a channel created during server bootstrap."""

    id: UUID
    server_id: UUID
    name: str
    kind: str
    created_at: datetime


class ServerResponse(BaseModel):
    """Public representation of a newly created server."""

    id: UUID
    name: str
    icon_url: str | None
    owner_membership_id: UUID
    default_role_id: UUID
    created_at: datetime


class CreateServerResponse(BaseModel):
    """Combined response returned after successful server creation."""

    server: ServerResponse
    channels: list[ChannelResponse]


class NavigationServerResponse(BaseModel):
    """Server data required to identify an accessible navigation destination."""

    id: UUID
    name: str
    icon_url: str | None


class NavigationChannelResponse(BaseModel):
    """Channel data required to render a server navigation entry."""

    id: UUID
    name: str
    kind: str


class ServerNavigationResponse(BaseModel):
    """Accessible server and its channels for the navigation client."""

    server: NavigationServerResponse
    channels: list[NavigationChannelResponse]


class CreateChannelRequest(BaseModel):
    """Client payload for creating a text or voice channel in a server."""

    name: str = Field(min_length=1, max_length=100)
    kind: str = Field(pattern="^(text|voice)$")
    topic: str = Field(default="", max_length=1024)
    category_id: UUID | None = None

    @field_validator("name")
    @classmethod
    def name_must_be_normalized(cls, value: str) -> str:
        if "\x00" in value:
            raise ValueError("Channel name must not contain null bytes")
        stripped = value.strip().lower()
        if not stripped:
            raise ValueError("Channel name must not be blank")
        if not all(c.isprintable() for c in stripped) or any(c in "\r\n\t" for c in stripped):
            raise ValueError(
                "Channel name must only contain printable characters and no line breaks"
            )
        return stripped

    @field_validator("topic")
    @classmethod
    def topic_must_be_sanitized(cls, value: str) -> str:
        if "\x00" in value:
            raise ValueError("Channel topic must not contain null bytes")
        stripped = value.strip()
        if not all(c.isprintable() for c in stripped if c != "\n") or any(
            c in "\r\t" for c in stripped
        ):
            raise ValueError("Channel topic must only contain printable characters")
        return stripped


class ChannelDetailResponse(BaseModel):
    """Detailed public representation of a community channel."""

    id: UUID
    server_id: UUID
    category_id: UUID | None
    name: str
    kind: str
    topic: str
    version: int
    created_at: datetime


class DeleteChannelRequest(BaseModel):
    """Explicit confirmation payload for channel deletion.

    The client must send the channel's current name to prevent accidental
    deletions.  The comparison is case-sensitive against the stored
    (already-lowered) name.
    """

    confirm_channel_name: str = Field(min_length=1, max_length=100)

    @field_validator("confirm_channel_name")
    @classmethod
    def confirmation_must_be_non_blank(cls, value: str) -> str:
        stripped = value.strip().lower()
        if not stripped:
            raise ValueError("Confirmation channel name must not be blank")
        return stripped


class ChannelDeletionResponse(BaseModel):
    """Acknowledgement that a channel has been fenced and cleanup enqueued."""

    channel_id: UUID
    server_id: UUID
    requested_at: datetime


class PurgeAcknowledgementRequest(BaseModel):
    """Payload from Communications or Notifications confirming purge completion."""

    channel_id: UUID
    server_id: UUID
    service: str = Field(pattern="^(communications|notifications)$")
    event_id: UUID
