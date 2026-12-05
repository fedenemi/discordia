import logging
from contextlib import nullcontext
from dataclasses import dataclass
from typing import Protocol
from uuid import UUID

import httpx
from pydantic import ValidationError

from app.core.config import ResilienceSettings, ServersSettings
from app.core.request_context import request_id_headers
from app.integrations.resilience import CircuitOpenError, DependencyReads
from app.integrations.schemas import (
    ChannelAccessDecisionRequest,
    ChannelAccessDecisionResponse,
    ChannelVisibilityResponse,
    CustomEmojiDecision,
    ServerNavigationAccessDecision,
)

logger = logging.getLogger(__name__)


class ChannelAccessUnavailable(RuntimeError):
    """Represent an unavailable or inconsistent Servers authorization response.

    Notification delivery must distinguish a confirmed denial from missing authority:
    treating a timeout as membership loss could clear a valid user's cached scope, while
    treating it as permission could disclose activity. Existing chat methods retain
    their boolean fail-closed contract; the unread feed uses this explicit failure.
    """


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

    async def server_metrics_access(self, user_id: UUID, server_id: UUID) -> int:
        """Return current Servers authority, never an inferred channel or staff grant."""
        ...

    async def get_navigation_membership(
        self, user_id: UUID, server_id: UUID
    ) -> ServerNavigationAccessDecision | None:
        """Authorize invalidation watches by membership, never by channel visibility."""
        ...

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

    async def can_speak(self, user_id: UUID, channel_id: UUID, server_id: UUID) -> bool:
        """Return microphone capability, or raise ChannelAccessUnavailable on outage."""
        ...

    async def resolve_reaction_admission(
        self, user_id: UUID, channel_id: UUID, *, adding: bool
    ) -> ChannelAccessAdmission | None:
        """Require a current text decision, using add_reactions only when adding."""
        ...

    async def resolve_custom_emoji(self, server_id: UUID, emoji_id: UUID) -> str | None:
        """Return the emoji's canonical name, None when unavailable, or raise on outage."""
        ...

    async def can_manage_messages(self, user_id: UUID, channel_id: UUID, server_id: UUID) -> bool:
        """Return Servers' current decision for deleting another member's message."""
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

    async def can_observe_voice(self, user_id: UUID, channel_id: UUID, server_id: UUID) -> bool:
        """Require visibility of a voice channel without granting voice admission."""
        ...

    async def resolve_voice_admission(
        self, user_id: UUID, channel_id: UUID, server_id: UUID
    ) -> ChannelAccessAdmission | None:
        """Return a voice admission, None when denied, or raise ChannelAccessUnavailable."""
        if await self.can_connect_voice(user_id, channel_id, server_id):
            return ChannelAccessAdmission(server_id=server_id, access_version=None)
        return None


class DefaultChannelAccessVerifier:
    """Default standalone channel access verifier.

    Admits requests in standalone development mode.
    """

    async def server_metrics_access(self, user_id: UUID, server_id: UUID) -> int:
        """Fail closed when standalone mode cannot establish server administration."""
        return 404

    async def get_navigation_membership(
        self, user_id: UUID, server_id: UUID
    ) -> ServerNavigationAccessDecision | None:
        """Deny watches without Servers; standalone cannot establish membership."""
        return None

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

    async def can_speak(self, user_id: UUID, channel_id: UUID, server_id: UUID) -> bool:
        """Deny signaling without the authoritative mute decision from Servers."""
        return False

    async def resolve_reaction_admission(
        self, user_id: UUID, channel_id: UUID, *, adding: bool
    ) -> ChannelAccessAdmission | None:
        """Require a current text decision, using add_reactions only when adding."""
        return None

    async def resolve_custom_emoji(self, server_id: UUID, emoji_id: UUID) -> str | None:
        """Refuse to vouch for a server-owned emoji without the Servers catalog."""
        raise ChannelAccessUnavailable("current Servers emoji decisions are unavailable")

    async def can_manage_messages(self, user_id: UUID, channel_id: UUID, server_id: UUID) -> bool:
        """Deny foreign-message deletion without an authoritative Servers decision."""
        return False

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

    async def can_observe_voice(self, user_id: UUID, channel_id: UUID, server_id: UUID) -> bool:
        """Deny observation without an authoritative channel-kind decision."""
        return False

    async def resolve_voice_admission(
        self, user_id: UUID, channel_id: UUID, server_id: UUID
    ) -> ChannelAccessAdmission | None:
        """Deny voice without a Servers-owned decision snapshot."""
        return None


class HttpServersChannelAccessVerifier:
    """Channel access verifier making HTTP queries to the Servers internal API.

    Every request is a read-only decision, so each one runs through the Servers
    ``DependencyReads`` policy: transient failures are retried within a bounded
    budget and a circuit breaker rejects calls during an outage. The process lends
    the instance it shares with the other Servers adapters; a standalone verifier
    gets its own with default settings. Retries and rejections never change an
    outcome: they end in the same denied or unavailable result as one failed call.
    """

    def __init__(
        self,
        settings: ServersSettings,
        client: httpx.AsyncClient | None = None,
        reads: DependencyReads | None = None,
    ) -> None:
        self._settings = settings
        self._client = client
        self._reads = reads or DependencyReads(
            "servers", ResilienceSettings(), settings.timeout_seconds
        )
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
        one. Missing/failed responses never grant access, so None means denied. A
        read rejected by the open circuit is denied the same way; only its log
        level differs, because the breaker already reported the outage once and a
        warning per rejected command would bury it.
        """
        request = ChannelAccessDecisionRequest(
            user_id=user_id,
            channel_id=channel_id,
            server_id=server_id,
            permission=permission,
        )
        headers = self._headers()
        context = nullcontext(self._client) if self._client is not None else httpx.AsyncClient()
        try:
            async with context as client:
                response = await self._reads.run(
                    lambda: client.post(
                        self._endpoint,
                        json=request.model_dump(mode="json", exclude_none=True),
                        headers=headers,
                        timeout=self._settings.timeout_seconds,
                    )
                )
            if response.status_code == 200:
                return ChannelAccessDecisionResponse.model_validate(response.json())
            if response.status_code not in (403, 404):
                logger.warning("Unexpected Servers access status %s", response.status_code)
        except CircuitOpenError:
            logger.debug("Servers circuit is open; channel access denied without a request")
        except Exception as exc:
            logger.warning("Failed to query Servers channel access: %s", type(exc).__name__)
        return None

    async def _check_access(
        self,
        user_id: UUID,
        channel_id: UUID,
        server_id: UUID | None = None,
        permission: str | None = None,
        require_voice: bool = False,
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
                not (require_voice or permission == "connect_voice")
                or (decision.server_id == server_id and not decision.text_channel)
            )
        )

    def _headers(self) -> dict[str, str]:
        """Build the service-authenticated headers of every decision request.

        The current request id is forwarded so Servers logs the same value; a
        retried read repeats these headers unchanged.
        """
        headers = {"Content-Type": "application/json", **request_id_headers()}
        if self._settings.service_credential:
            headers[self._settings.service_auth_header] = self._settings.service_credential
        return headers

    async def _post_access(
        self, payload: dict[str, object], *, endpoint: str | None = None
    ) -> httpx.Response:
        """Call the existing Servers decision endpoint with bounded shared settings.

        The unread path reuses the configured endpoint, service credential, timeout,
        and lifespan client. Transport failures cross this adapter as one safe typed
        error so callers never confuse provider failure with an access denial. That
        includes a read whose retries ran out and one the open circuit rejected.
        """
        context = nullcontext(self._client) if self._client is not None else httpx.AsyncClient()
        try:
            async with context as client:
                return await self._reads.run(
                    lambda: client.post(
                        endpoint or self._endpoint,
                        json=payload,
                        headers=self._headers(),
                        timeout=self._settings.timeout_seconds,
                    )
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

    async def server_metrics_access(self, user_id: UUID, server_id: UUID) -> int:
        """Recheck current community administration with the existing bounded client.

        A provider outage or malformed grant is unavailable, never permission.
        Status distinctions preserve Servers' nonmember and limited-member policy.
        """
        endpoint = (
            self._settings.base_url.rstrip("/") + "/internal/v1/server-metrics-access-decisions"
        )
        response = await self._post_access(
            {"user_id": str(user_id), "server_id": str(server_id)}, endpoint=endpoint
        )
        if response.status_code in (403, 404):
            return response.status_code
        body = self._allowed_body(response)
        if body != {"allowed": True, "server_id": str(server_id)}:
            raise ChannelAccessUnavailable("Servers metric decision is invalid")
        return 200

    async def get_navigation_membership(
        self, user_id: UUID, server_id: UUID
    ) -> ServerNavigationAccessDecision | None:
        """Ask Servers for current active membership, retaining zero-role watchers.

        The existing lifespan client, credential, and timeout protect this internal
        request. Only a confirmed denial removes a watch; transport and malformed
        replies raise a safe unavailable error and must not imply membership loss.
        """
        endpoint = (
            self._settings.base_url.rstrip("/") + "/internal/v1/server-navigation-access-decisions"
        )
        response = await self._post_access(
            {"user_id": str(user_id), "server_id": str(server_id)}, endpoint=endpoint
        )
        body = self._allowed_body(response)
        if body is None:
            return None
        try:
            decision = ServerNavigationAccessDecision.model_validate(body)
            if decision.server_id != server_id:
                raise ValueError("Navigation scope mismatch")
            return decision
        except (ValidationError, ValueError) as exc:
            raise ChannelAccessUnavailable("Servers navigation decision is invalid") from exc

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

    async def _message_decision(
        self, user_id: UUID, channel_id: UUID, server_id: UUID | None, permission: str
    ) -> ChannelAccessAdmission | None:
        """Distinguish a confirmed denial from an unavailable message decision.

        A positive decision must identify a text channel and its current server;
        incomplete responses cannot authorize a write or select a filter list.
        """
        request = ChannelAccessDecisionRequest(
            user_id=user_id, channel_id=channel_id, server_id=server_id, permission=permission
        )
        body = self._allowed_body(
            await self._post_access(request.model_dump(mode="json", exclude_none=True))
        )
        if body is None:
            return None
        try:
            decision = ChannelAccessDecisionResponse.model_validate(body)
            if (
                type(body.get("text_channel")) is not bool
                or decision.server_id is None
                or type(body.get("access_version")) is not int
                or decision.access_version is None
                or decision.access_version <= 0
                or (server_id is not None and decision.server_id != server_id)
            ):
                raise ChannelAccessUnavailable("Servers access decision is invalid")
            if not decision.text_channel:
                return None
            return ChannelAccessAdmission(decision.server_id, decision.access_version)
        except (ValidationError, TypeError, ValueError) as exc:
            raise ChannelAccessUnavailable("Servers access decision is invalid") from exc

    async def resolve_message_view_admission(
        self, user_id: UUID, channel_id: UUID
    ) -> ChannelAccessAdmission | None:
        """Resolve an edit's current view authority without treating outage as denial."""
        return await self._message_decision(user_id, channel_id, None, "view_channels")

    async def resolve_send_admission(
        self, user_id: UUID, channel_id: UUID, server_id: UUID
    ) -> ChannelAccessAdmission | None:
        """Require a scoped, versioned, text-channel send decision."""
        return await self._message_decision(user_id, channel_id, server_id, "send_messages")

    async def can_connect_voice(self, user_id: UUID, channel_id: UUID, server_id: UUID) -> bool:
        """Ask Servers for current permission; visibility alone never admits voice.

        The response must also identify the requested server and a non-text channel.
        An unavailable provider fails closed, including during periodic revalidation.
        """
        return await self._check_access(
            user_id, channel_id, server_id=server_id, permission="connect_voice"
        )

    async def _voice_decision(
        self, user_id: UUID, channel_id: UUID, server_id: UUID, permission: str
    ) -> ChannelAccessDecisionResponse | None:
        """Return a granted voice-scoped decision, None on denial, or raise on outage.

        Voice rechecks participants who are already inside a live room, so the
        boolean fail-closed contract used by text is unsafe here: reading a slow
        or overloaded Servers as a denial evicts and force-mutes everyone in the
        call. A timeout, an open circuit, an unexpected status or a malformed body
        therefore raises ``ChannelAccessUnavailable``. Only 403/404, an explicit
        denial, another server's decision or a text channel return None. Callers
        still never grant anything on outage; they only avoid treating it as loss.
        """
        request = ChannelAccessDecisionRequest(
            user_id=user_id, channel_id=channel_id, server_id=server_id, permission=permission
        )
        response = await self._post_access(request.model_dump(mode="json", exclude_none=True))
        body = self._allowed_body(response)
        if body is None:
            return None
        try:
            decision = ChannelAccessDecisionResponse.model_validate(body)
        except ValidationError as exc:
            raise ChannelAccessUnavailable("Servers access decision is invalid") from exc
        if decision.server_id != server_id or decision.text_channel:
            return None
        return decision

    async def can_speak(self, user_id: UUID, channel_id: UUID, server_id: UUID) -> bool:
        """Return microphone capability without deciding listen-only admission.

        Role denial and moderation both deny speak. Participation uses its own
        provider decision so a listener is retained while a moderation mute is
        evicted. Scope and voice kind must still match. Provider failure raises
        ``ChannelAccessUnavailable`` instead of answering False: a False here
        force-mutes a live participant, which an outage must not do.
        """
        return await self._voice_decision(user_id, channel_id, server_id, "speak") is not None

    async def resolve_reaction_admission(
        self, user_id: UUID, channel_id: UUID, *, adding: bool
    ) -> ChannelAccessAdmission | None:
        """Fail closed on denial, malformed authority or provider unavailability.

        Unlike permissive development view checks, reactions always need a real
        Servers text-channel decision. Losing add_reactions still permits removal
        under current visibility. The returned server scopes the storage transaction.
        """
        request = ChannelAccessDecisionRequest(
            user_id=user_id,
            channel_id=channel_id,
            permission="add_reactions" if adding else "view_channels",
        )
        body = self._allowed_body(
            await self._post_access(request.model_dump(mode="json", exclude_none=True))
        )
        if body is None:
            return None
        if type(body.get("text_channel")) is not bool:
            raise ChannelAccessUnavailable("Servers access decision is incomplete")
        if not body["text_channel"]:
            return None
        self._required_uuid(body, "membership_id")
        version = self._required_version(body)
        if version <= 0:
            raise ChannelAccessUnavailable("Servers access decision is invalid")
        return ChannelAccessAdmission(
            server_id=self._required_uuid(body, "server_id"),
            access_version=version,
        )

    async def resolve_custom_emoji(self, server_id: UUID, emoji_id: UUID) -> str | None:
        """Ask Servers whether a custom emoji can be newly used in this server.

        This is an availability decision, not an actor grant: the caller must already
        hold a current add_reactions admission whose server scope is passed here, so a
        user cannot borrow another server's emoji. A 404 means missing, deleted,
        foreign or suspended scope and returns None. Transport failures, other statuses
        and any response that does not echo the requested ID with a valid name raise
        ChannelAccessUnavailable, so an outage never admits an unverified emoji.
        The existing lifespan client, internal credential and timeout are reused.
        """
        endpoint = self._settings.base_url.rstrip("/") + "/internal/v1/custom-emoji-decisions"
        response = await self._post_access(
            {"server_id": str(server_id), "emoji_id": str(emoji_id)}, endpoint=endpoint
        )
        if response.status_code == 403:
            raise ChannelAccessUnavailable("Servers emoji decision is unavailable")
        body = self._allowed_body(response)
        if body is None:
            return None
        try:
            decision = CustomEmojiDecision.model_validate(body)
        except ValidationError as exc:
            raise ChannelAccessUnavailable("Servers emoji decision is invalid") from exc
        if decision.emoji_id != emoji_id:
            raise ChannelAccessUnavailable("Servers emoji decision is invalid")
        return decision.name

    async def can_manage_messages(self, user_id: UUID, channel_id: UUID, server_id: UUID) -> bool:
        """Ask Servers for the channel-scoped moderation grant, failing closed."""
        return await self._check_access(
            user_id, channel_id, server_id=server_id, permission="manage_messages"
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

    async def resolve_voice_admission(
        self, user_id: UUID, channel_id: UUID, server_id: UUID
    ) -> ChannelAccessAdmission | None:
        """Require connect access without a moderation mute, independently of speak.

        Older Servers reject this internal-only permission, failing closed until
        the provider is upgraded. Missing resources and restrictions stay opaque.
        Provider failure raises ``ChannelAccessUnavailable`` (see ``_voice_decision``).
        """
        decision = await self._voice_decision(user_id, channel_id, server_id, "voice_participation")
        if (
            decision is None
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
