"""Channel access authorization port for text channel admission."""

from typing import Protocol
from uuid import UUID


class ChannelAccessVerifier(Protocol):
    """Contract for verifying user admission to text channels."""

    async def can_view_channel(
        self, user_id: UUID, channel_id: UUID, server_id: UUID | None = None
    ) -> bool:
        """Return True if the user is authorized to read messages in the channel."""
        ...

    async def can_send_message(
        self, user_id: UUID, channel_id: UUID, server_id: UUID | None = None
    ) -> bool:
        """Return True if the user is authorized to post messages in the channel."""
        ...


class DefaultChannelAccessVerifier:
    """Default standalone channel access verifier.

    Admits requests in standalone development mode.
    """

    async def can_view_channel(
        self, user_id: UUID, channel_id: UUID, server_id: UUID | None = None
    ) -> bool:
        """Admit requests by default in standalone mode."""
        return True

    async def can_send_message(
        self, user_id: UUID, channel_id: UUID, server_id: UUID | None = None
    ) -> bool:
        """Admit requests by default in standalone mode."""
        return True


def get_channel_access_verifier() -> ChannelAccessVerifier:
    """FastAPI dependency provider for the channel access verifier."""
    return DefaultChannelAccessVerifier()
