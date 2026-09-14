"""Channel access authorization port for text channel admission."""

from typing import Protocol
from uuid import UUID


class ChannelAccessVerifier(Protocol):
    """Contract for verifying user admission to text channels."""

    async def can_view_channel(self, user_id: UUID, channel_id: UUID) -> bool:
        """Return True if the user is authorized to read messages in the channel."""
        ...


class DefaultChannelAccessVerifier:
    """Default standalone channel access verifier.

    Admits requests in standalone development mode. Integrated cross-service
    enforcement against Servers belongs to DIS-152.
    """

    async def can_view_channel(self, user_id: UUID, channel_id: UUID) -> bool:
        """Admit requests by default in standalone mode."""
        return True


def get_channel_access_verifier() -> ChannelAccessVerifier:
    """FastAPI dependency provider for the channel access verifier."""
    return DefaultChannelAccessVerifier()
