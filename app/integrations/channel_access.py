import logging
from typing import Protocol
from uuid import UUID

import httpx
from pydantic import ValidationError

from app.core.config import ServersSettings
from app.integrations.schemas import (
    ChannelAccessDecisionRequest,
    ChannelAccessDecisionResponse,
    ChannelVisibilityResponse,
)

logger = logging.getLogger(__name__)


class ChannelAccessUnavailable(RuntimeError):
    """Represent an unavailable or inconsistent Servers authorization response.

    Notification delivery must distinguish a confirmed denial from missing authority:
    treating a timeout as membership loss could clear a valid user's cached scope, while
    treating it as permission could disclose activity. Existing chat methods retain
    their boolean fail-closed contract; the unread feed uses this explicit failure.
    """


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

    async def get_channel_decision(
        self, user_id: UUID, channel_id: UUID, server_id: UUID | None = None
    ) -> ChannelAccessDecisionResponse | None:
        """Return a current channel decision or None only for confirmed denial."""
        ...

    async def get_server_visibility(
        self, user_id: UUID, server_id: UUID
    ) -> ChannelVisibilityResponse | None:
        """Return a complete current text-channel visibility page or confirmed denial."""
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

    async def get_channel_decision(
        self, user_id: UUID, channel_id: UUID, server_id: UUID | None = None
    ) -> ChannelAccessDecisionResponse | None:
        """Refuse unread authorization when the development chat fallback is active.

        This permissive adapter has no current membership or visibility authority, so
        it may support isolated message demos but cannot authorize notification data.
        """
        raise ChannelAccessUnavailable("current Servers decisions are unavailable")

    async def get_server_visibility(
        self, user_id: UUID, server_id: UUID
    ) -> ChannelVisibilityResponse | None:
        """Refuse to manufacture a visibility page without the Servers authority."""
        raise ChannelAccessUnavailable("current Servers visibility is unavailable")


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

    def _headers(self) -> dict[str, str]:
        """Build the same service-authenticated headers used by chat admission."""
        headers = {"Content-Type": "application/json"}
        if self._settings.service_credential:
            headers[self._settings.service_auth_header] = self._settings.service_credential
        return headers

    async def _post_access(self, payload: dict[str, object]) -> httpx.Response:
        """Call the existing Servers decision endpoint with bounded shared settings.

        The unread path reuses the configured endpoint, service credential, timeout,
        and lifespan client. Transport failures cross this adapter as one safe typed
        error so callers never confuse provider failure with an access denial.
        """
        try:
            if self._client is not None:
                return await self._client.post(
                    self._endpoint,
                    json=payload,
                    headers=self._headers(),
                    timeout=self._settings.timeout_seconds,
                )
            async with httpx.AsyncClient() as client:
                return await client.post(
                    self._endpoint,
                    json=payload,
                    headers=self._headers(),
                    timeout=self._settings.timeout_seconds,
                )
        except httpx.HTTPError as exc:
            raise ChannelAccessUnavailable("Servers access decision is unavailable") from exc

    @staticmethod
    def _allowed_body(response: httpx.Response) -> dict[str, object] | None:
        """Return an allowed JSON object or distinguish denial from provider failure."""
        if response.status_code in (403, 404):
            return None
        if response.status_code != 200:
            raise ChannelAccessUnavailable("Servers access decision is unavailable")
        try:
            body = response.json()
        except (ValueError, TypeError) as exc:
            raise ChannelAccessUnavailable("Servers access decision is invalid") from exc
        if not isinstance(body, dict) or type(body.get("allowed")) is not bool:
            raise ChannelAccessUnavailable("Servers access decision is invalid")
        return body if body["allowed"] else None

    @staticmethod
    def _required_uuid(body: dict[str, object], field: str) -> UUID:
        """Parse a canonical UUID supplied by the trusted Servers response."""
        value = body.get(field)
        if not isinstance(value, str):
            raise ChannelAccessUnavailable("Servers access decision is incomplete")
        try:
            parsed = UUID(value)
        except ValueError as exc:
            raise ChannelAccessUnavailable("Servers access decision is invalid") from exc
        if str(parsed) != value:
            raise ChannelAccessUnavailable("Servers access decision is invalid")
        return parsed

    @staticmethod
    def _required_version(body: dict[str, object]) -> int:
        """Require the provider's ordering hint to be an integer, not a JSON bool."""
        value = body.get("access_version")
        if type(value) is not int or value < 0:
            raise ChannelAccessUnavailable("Servers access decision is incomplete")
        return value

    async def get_channel_decision(
        self, user_id: UUID, channel_id: UUID, server_id: UUID | None = None
    ) -> ChannelAccessDecisionResponse | None:
        """Return a current positive channel decision, confirmed denial, or outage.

        This request is used for activity invalidations, where a stale cached page is
        insufficient to prove that the socket may learn a channel changed. A timeout,
        malformed body, or upstream error raises; only an explicit denial returns None.
        """
        request = ChannelAccessDecisionRequest(
            user_id=user_id,
            channel_id=channel_id,
            server_id=server_id,
            permission="view_channels",
        )
        response = await self._post_access(request.model_dump(mode="json", exclude_none=True))
        body = self._allowed_body(response)
        if body is None:
            return None
        try:
            text_channel = body.get("text_channel")
            if type(text_channel) is not bool:
                raise ChannelAccessUnavailable("Servers access decision is incomplete")
            if not text_channel:
                return None
            decision = ChannelAccessDecisionResponse.model_validate(body)
            response_server = self._required_uuid(body, "server_id")
            response_membership = self._required_uuid(body, "membership_id")
            if (
                decision.server_id != response_server
                or decision.membership_id != response_membership
            ):
                raise ChannelAccessUnavailable("Servers access decision is incomplete")
            if server_id is not None and response_server != server_id:
                raise ChannelAccessUnavailable("Servers access decision is inconsistent")
            self._required_version(body)
            return decision
        except (ValidationError, TypeError, ValueError) as exc:
            if isinstance(exc, ChannelAccessUnavailable):
                raise
            raise ChannelAccessUnavailable("Servers access decision is invalid") from exc

    async def get_server_visibility(
        self, user_id: UUID, server_id: UUID
    ) -> ChannelVisibilityResponse | None:
        """Aggregate every current 100-channel page into one consistent admission.

        Communications retains this page only to scope later fence checks; each use of
        it still requires current Servers authority. A denied page removes the scope,
        while transport, cursor, page-shape, identity, or incarnation inconsistencies
        fail closed as provider unavailability instead of admitting partial visibility.
        """
        cursor: str | None = None
        seen_cursors: set[str] = set()
        channels: list[UUID] = []
        seen_channels: set[UUID] = set()
        expected_membership: UUID | None = None
        expected_version: int | None = None
        while True:
            page = await self._request_visibility_page(user_id, server_id, cursor)
            if page is None:
                return None
            expected_membership, expected_version = self._merge_visibility_page(
                page,
                expected_membership,
                expected_version,
                channels,
                seen_channels,
            )
            cursor = page.next_cursor
            if cursor is None:
                return ChannelVisibilityResponse(
                    server_id=page.server_id,
                    membership_id=page.membership_id,
                    access_version=page.access_version,
                    text_channel_ids=channels,
                    next_cursor=None,
                )
            if not cursor or cursor in seen_cursors:
                raise ChannelAccessUnavailable("Servers visibility cursor is inconsistent")
            seen_cursors.add(cursor)

    async def _request_visibility_page(
        self, user_id: UUID, server_id: UUID, cursor: str | None
    ) -> ChannelVisibilityResponse | None:
        """Request and validate one page, keeping explicit denial distinct from outages."""
        request: dict[str, object] = {
            "user_id": str(user_id),
            "server_id": str(server_id),
            "limit": 100,
        }
        if cursor is not None:
            request["cursor"] = cursor
        response = await self._post_access(request)
        body = self._allowed_body(response)
        return None if body is None else self._visibility_page(body, server_id)

    @staticmethod
    def _merge_visibility_page(
        page: ChannelVisibilityResponse,
        expected_membership: UUID | None,
        expected_version: int | None,
        channels: list[UUID],
        seen_channels: set[UUID],
    ) -> tuple[UUID, int]:
        """Accumulate distinct channels only when page identity and version stay fixed."""
        if expected_membership is not None and (
            page.membership_id != expected_membership or page.access_version != expected_version
        ):
            raise ChannelAccessUnavailable("Servers visibility pages are inconsistent")
        for channel in page.text_channel_ids:
            if channel in seen_channels:
                raise ChannelAccessUnavailable("Servers visibility pages overlap")
            seen_channels.add(channel)
            channels.append(channel)
        return page.membership_id, page.access_version

    @classmethod
    def _visibility_page(
        cls, body: dict[str, object], requested_server: UUID
    ) -> ChannelVisibilityResponse:
        """Validate one page before its IDs can affect a socket's admitted scope."""
        try:
            page_server = cls._required_uuid(body, "server_id")
            membership = cls._required_uuid(body, "membership_id")
            version = cls._required_version(body)
            raw_channels = body.get("text_channel_ids")
            cursor = body.get("next_cursor")
            if "next_cursor" not in body:
                raise ChannelAccessUnavailable("Servers visibility cursor is missing")
            if page_server != requested_server:
                raise ChannelAccessUnavailable("Servers returned another server scope")
            if not isinstance(raw_channels, list) or len(raw_channels) > 100:
                raise ChannelAccessUnavailable("Servers visibility page is invalid")
            if cursor is not None and not isinstance(cursor, str):
                raise ChannelAccessUnavailable("Servers visibility cursor is invalid")
            parsed_channels = [cls._parse_channel_id(channel_id) for channel_id in raw_channels]
            if len(set(parsed_channels)) != len(parsed_channels):
                raise ChannelAccessUnavailable("Servers visibility page has duplicates")
            return ChannelVisibilityResponse(
                server_id=page_server,
                membership_id=membership,
                access_version=version,
                text_channel_ids=parsed_channels,
                next_cursor=cursor,
            )
        except ValidationError as exc:
            raise ChannelAccessUnavailable("Servers visibility page is invalid") from exc

    @staticmethod
    def _parse_channel_id(value: object) -> UUID:
        """Require a canonical channel UUID in the provider's visibility page."""
        if not isinstance(value, str):
            raise ChannelAccessUnavailable("Servers visibility page is invalid")
        try:
            parsed = UUID(value)
        except ValueError as exc:
            raise ChannelAccessUnavailable("Servers visibility page is invalid") from exc
        if str(parsed) != value:
            raise ChannelAccessUnavailable("Servers visibility page is invalid")
        return parsed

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
