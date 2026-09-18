import logging
from typing import Protocol
from uuid import UUID

import httpx

from app.core.config import ServersSettings
from app.integrations.schemas import ChannelAccessDecisionRequest, ChannelAccessDecisionResponse

logger = logging.getLogger(__name__)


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
    ) -> bool:
        request_dto = ChannelAccessDecisionRequest(
            user_id=user_id,
            channel_id=channel_id,
            server_id=server_id,
            permission=permission,
        )

        headers: dict[str, str] = {
            "Content-Type": "application/json",
        }
        if self._settings.service_credential:
            headers[self._settings.service_auth_header] = self._settings.service_credential

        payload = request_dto.model_dump(mode="json", exclude_none=True)

        try:
            if self._client is not None:
                response = await self._client.post(
                    self._endpoint,
                    json=payload,
                    headers=headers,
                    timeout=self._settings.timeout_seconds,
                )
            else:
                async with httpx.AsyncClient() as client:
                    response = await client.post(
                        self._endpoint,
                        json=payload,
                        headers=headers,
                        timeout=self._settings.timeout_seconds,
                    )

            if response.status_code == 200:
                decision = ChannelAccessDecisionResponse.model_validate(response.json())
                return decision.allowed
            if response.status_code in (403, 404):
                return False

            logger.warning(
                "Unexpected response status %s from Servers channel access endpoint",
                response.status_code,
            )
            return False
        except Exception as exc:
            logger.warning("Failed to query Servers channel access: %s", exc)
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


_global_verifier: ChannelAccessVerifier = DefaultChannelAccessVerifier()


def get_channel_access_verifier() -> ChannelAccessVerifier:
    """FastAPI dependency provider for the channel access verifier."""
    return _global_verifier


def set_channel_access_verifier(verifier: ChannelAccessVerifier) -> None:
    """Set the application-wide channel access verifier."""
    global _global_verifier
    _global_verifier = verifier
