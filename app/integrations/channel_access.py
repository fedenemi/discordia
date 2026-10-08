import logging
from contextlib import nullcontext
from dataclasses import dataclass
from typing import Protocol
from uuid import UUID

import httpx

from app.core.config import ServersSettings
from app.integrations.schemas import ChannelAccessDecisionRequest, ChannelAccessDecisionResponse

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class ChannelAccessAdmission:
    """A granted decision plus its server scope and access-version snapshot.

    Either field may be None only for standalone or test verifiers that cannot
    provide Servers-owned scope. Integrated realtime admission requires both so a
    newer synchronous grant can supersede only an older local suspension fence.
    """

    server_id: UUID | None
    access_version: int | None


class ChannelAccessVerifier(Protocol):
    """Servers-owned admission decisions for text and voice channels."""

    async def can_view_channel(
        self, user_id: UUID, channel_id: UUID, server_id: UUID | None = None
    ) -> bool:
        """Return True if the user is authorized to read messages in the channel."""
        ...

    async def resolve_view_admission(
        self, user_id: UUID, channel_id: UUID
    ) -> ChannelAccessAdmission | None:
        """Return a granted view admission with Servers scope, or None when denied.

        The default derives an unscoped admission from the boolean decision so
        verifiers without a richer Servers response keep working. Real-time
        admission uses this form because versioned suspension enforcement needs
        the decision snapshot, not just the permission outcome.
        """
        if await self.can_view_channel(user_id, channel_id):
            return ChannelAccessAdmission(server_id=None, access_version=None)
        return None

    async def can_send_message(
        self, user_id: UUID, channel_id: UUID, server_id: UUID | None = None
    ) -> bool:
        """Return True if the user is authorized to post messages in the channel."""
        ...

    async def resolve_send_admission(
        self, user_id: UUID, channel_id: UUID, server_id: UUID
    ) -> ChannelAccessAdmission | None:
        """Return a granted send admission with Servers scope, or None when denied."""
        if await self.can_send_message(user_id, channel_id, server_id):
            return ChannelAccessAdmission(server_id=server_id, access_version=None)
        return None

    async def can_connect_voice(self, user_id: UUID, channel_id: UUID, server_id: UUID) -> bool:
        """Require current voice admission for the requested server and channel."""
        ...

    async def resolve_voice_admission(
        self, user_id: UUID, channel_id: UUID, server_id: UUID
    ) -> ChannelAccessAdmission | None:
        """Return a granted voice admission with Servers scope, or None when denied."""
        if await self.can_connect_voice(user_id, channel_id, server_id):
            return ChannelAccessAdmission(server_id=server_id, access_version=None)
        return None


class DefaultChannelAccessVerifier:
    """Default standalone channel access verifier.

    Admits requests in standalone development mode.
    """

    async def can_view_channel(
        self, user_id: UUID, channel_id: UUID, server_id: UUID | None = None
    ) -> bool:
        """Admit requests by default in standalone mode."""
        return True

    async def resolve_view_admission(
        self, user_id: UUID, channel_id: UUID
    ) -> ChannelAccessAdmission | None:
        """Admit in standalone mode without claiming to know the owning server."""
        return ChannelAccessAdmission(server_id=None, access_version=None)

    async def can_send_message(
        self, user_id: UUID, channel_id: UUID, server_id: UUID | None = None
    ) -> bool:
        """Admit requests by default in standalone mode."""
        return True

    async def resolve_send_admission(
        self, user_id: UUID, channel_id: UUID, server_id: UUID
    ) -> ChannelAccessAdmission | None:
        """Admit standalone sends without claiming a Servers access version."""
        return ChannelAccessAdmission(server_id=server_id, access_version=None)

    async def can_connect_voice(self, user_id: UUID, channel_id: UUID, server_id: UUID) -> bool:
        """Deny voice without Servers; standalone mode cannot establish channel kind."""
        return False

    async def resolve_voice_admission(
        self, user_id: UUID, channel_id: UUID, server_id: UUID
    ) -> ChannelAccessAdmission | None:
        """Deny voice without a Servers-owned decision snapshot."""
        return None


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

    async def _decision(
        self,
        user_id: UUID,
        channel_id: UUID,
        server_id: UUID | None = None,
        permission: str | None = None,
    ) -> ChannelAccessDecisionResponse | None:
        """Request one current Servers decision without borrowing the HTTP client.

        The application lends a lifespan client; standalone calls own a short-lived
        one. Missing/failed responses never grant access, so None means denied.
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
                return ChannelAccessDecisionResponse.model_validate(response.json())
            if response.status_code not in (403, 404):
                logger.warning("Unexpected Servers access status %s", response.status_code)
        except Exception as exc:
            logger.warning("Failed to query Servers channel access: %s", type(exc).__name__)
        return None

    async def _check_access(
        self,
        user_id: UUID,
        channel_id: UUID,
        server_id: UUID | None = None,
        permission: str | None = None,
    ) -> bool:
        """Reduce one Servers decision to the boolean admission contract.

        Voice additionally requires the requested server and channel kind, so a
        text grant cannot admit audio.
        """
        decision = await self._decision(user_id, channel_id, server_id, permission)
        return (
            decision is not None
            and decision.allowed
            and (
                permission != "connect_voice"
                or (decision.server_id == server_id and not decision.text_channel)
            )
        )

    async def can_view_channel(
        self, user_id: UUID, channel_id: UUID, server_id: UUID | None = None
    ) -> bool:
        """Return True if user can read messages in channel."""
        return await self._check_access(
            user_id, channel_id, server_id=server_id, permission="view_channels"
        )

    async def resolve_view_admission(
        self, user_id: UUID, channel_id: UUID
    ) -> ChannelAccessAdmission | None:
        """Return a complete granted admission from one Servers decision.

        Scope and version come from the same decision that authorizes the view. A
        missing field, denial, or unreachable provider fails closed because an
        unscoped or unversioned realtime grant could not be invalidated safely.
        """
        decision = await self._decision(user_id, channel_id, None, "view_channels")
        if (
            decision is None
            or not decision.allowed
            or decision.server_id is None
            or decision.access_version is None
            or decision.access_version <= 0
        ):
            return None
        return ChannelAccessAdmission(
            server_id=decision.server_id,
            access_version=decision.access_version,
        )

    async def can_send_message(
        self, user_id: UUID, channel_id: UUID, server_id: UUID | None = None
    ) -> bool:
        """Return True if user can send messages in the channel."""
        return await self._check_access(
            user_id, channel_id, server_id=server_id, permission="send_messages"
        )

    async def resolve_send_admission(
        self, user_id: UUID, channel_id: UUID, server_id: UUID
    ) -> ChannelAccessAdmission | None:
        """Require a scoped, versioned, text-channel send decision."""
        decision = await self._decision(user_id, channel_id, server_id, "send_messages")
        if (
            decision is None
            or not decision.allowed
            or decision.server_id != server_id
            or decision.access_version is None
            or decision.access_version <= 0
            or not decision.text_channel
        ):
            return None
        return ChannelAccessAdmission(server_id=server_id, access_version=decision.access_version)

    async def can_connect_voice(self, user_id: UUID, channel_id: UUID, server_id: UUID) -> bool:
        """Ask Servers for current permission; visibility alone never admits voice.

        The response must also identify the requested server and a non-text channel.
        An unavailable provider fails closed, including during periodic revalidation.
        """
        return await self._check_access(
            user_id, channel_id, server_id=server_id, permission="connect_voice"
        )

    async def resolve_voice_admission(
        self, user_id: UUID, channel_id: UUID, server_id: UUID
    ) -> ChannelAccessAdmission | None:
        """Require a scoped, versioned, voice-channel connection decision."""
        decision = await self._decision(user_id, channel_id, server_id, "connect_voice")
        if (
            decision is None
            or not decision.allowed
            or decision.server_id != server_id
            or decision.access_version is None
            or decision.access_version <= 0
            or decision.text_channel
        ):
            return None
        return ChannelAccessAdmission(server_id=server_id, access_version=decision.access_version)


_global_verifier: ChannelAccessVerifier = DefaultChannelAccessVerifier()


def get_channel_access_verifier() -> ChannelAccessVerifier:
    """FastAPI dependency provider for the channel access verifier."""
    return _global_verifier


def set_channel_access_verifier(verifier: ChannelAccessVerifier) -> None:
    """Set the application-wide channel access verifier."""
    global _global_verifier
    _global_verifier = verifier
