import logging
from contextlib import nullcontext
from typing import Protocol
from uuid import UUID

import httpx

from app.core.config import ServersSettings
from app.integrations.schemas import ChannelAccessDecisionRequest, ChannelAccessDecisionResponse

logger = logging.getLogger(__name__)


class ChannelAccessVerifier(Protocol):
    """Servers-owned admission decisions for text and voice channels."""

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

    async def can_connect_voice(self, user_id: UUID, channel_id: UUID, server_id: UUID) -> bool:
        """Require current voice admission for the requested server and channel."""
        ...

    async def can_observe_voice(self, user_id: UUID, channel_id: UUID, server_id: UUID) -> bool:
        """Require visibility of a voice channel without granting voice admission."""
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

    async def can_connect_voice(self, user_id: UUID, channel_id: UUID, server_id: UUID) -> bool:
        """Deny voice without Servers; standalone mode cannot establish channel kind."""
        return False

    async def can_observe_voice(self, user_id: UUID, channel_id: UUID, server_id: UUID) -> bool:
        """Deny observation without an authoritative channel-kind decision."""
        return False


class HttpServersChannelAccessVerifier:
    """Channel access verifier making HTTP queries to the Servers internal API."""

    def __init__(
        self,
        settings: ServersSettings,
        client: httpx.AsyncClient | None = None,
    ) -> None:
        self._settings = settings
        self._client = client
        self._endpoint = (
            f"{settings.base_url.rstrip('/')}/{settings.channel_access_path.lstrip('/')}"
        )

    async def _check_access(
        self,
        user_id: UUID,
        channel_id: UUID,
        server_id: UUID | None = None,
        permission: str | None = None,
        require_voice: bool = False,
    ) -> bool:
        """Require a current decision without borrowing ownership of the HTTP client.

        The application lends a lifespan client; standalone calls own a short-lived
        one. Missing/failed responses never grant access. Voice additionally requires
        the requested server and channel kind, so a text grant cannot admit audio.
        """
        request = ChannelAccessDecisionRequest(
            user_id=user_id,
            channel_id=channel_id,
            server_id=server_id,
            permission=permission,
        )
        headers = {"Content-Type": "application/json"}
        if self._settings.service_credential:
            headers[self._settings.service_auth_header] = self._settings.service_credential
        context = nullcontext(self._client) if self._client is not None else httpx.AsyncClient()
        try:
            async with context as client:
                response = await client.post(
                    self._endpoint,
                    json=request.model_dump(mode="json", exclude_none=True),
                    headers=headers,
                    timeout=self._settings.timeout_seconds,
                )
            if response.status_code == 200:
                decision = ChannelAccessDecisionResponse.model_validate(response.json())
                return decision.allowed and (
                    not (require_voice or permission == "connect_voice")
                    or (decision.server_id == server_id and not decision.text_channel)
                )
            if response.status_code not in (403, 404):
                logger.warning("Unexpected Servers access status %s", response.status_code)
        except Exception as exc:
            logger.warning("Failed to query Servers channel access: %s", type(exc).__name__)
        return False

    async def can_view_channel(
        self, user_id: UUID, channel_id: UUID, server_id: UUID | None = None
    ) -> bool:
        """Return True if user can read messages in the channel."""
        return await self._check_access(
            user_id, channel_id, server_id=server_id, permission="view_channels"
        )

    async def can_send_message(
        self, user_id: UUID, channel_id: UUID, server_id: UUID | None = None
    ) -> bool:
        """Return True if user can send messages in the channel."""
        return await self._check_access(
            user_id, channel_id, server_id=server_id, permission="send_messages"
        )

    async def can_connect_voice(self, user_id: UUID, channel_id: UUID, server_id: UUID) -> bool:
        """Ask Servers for current permission; visibility alone never admits voice.

        The response must also identify the requested server and a non-text channel.
        An unavailable provider fails closed, including during periodic revalidation.
        """
        return await self._check_access(
            user_id, channel_id, server_id=server_id, permission="connect_voice"
        )

    async def can_observe_voice(self, user_id: UUID, channel_id: UUID, server_id: UUID) -> bool:
        """Use Servers visibility, while requiring the matching server and voice kind.

        Watching the channel does not require or imply connect_voice. A generic text
        visibility response, malformed decision or unavailable provider fails closed.
        The existing HTTP contract already returns the needed kind and server facts.
        """
        return await self._check_access(
            user_id, channel_id, server_id=server_id, permission="view_channels", require_voice=True
        )


_global_verifier: ChannelAccessVerifier = DefaultChannelAccessVerifier()


def get_channel_access_verifier() -> ChannelAccessVerifier:
    """FastAPI dependency provider for the channel access verifier."""
    return _global_verifier


def set_channel_access_verifier(verifier: ChannelAccessVerifier) -> None:
    """Set the application-wide channel access verifier."""
    global _global_verifier
    _global_verifier = verifier
