"""Ask Servers who may receive a live event, with bounded and secret-safe I/O.

Communications relays client-facing events but owns none of the community data
in them. Two questions therefore go to Servers at delivery time: which servers a
connecting user belongs to, and which connected members a permission or channel
audience currently selects. Every failure is reported as unavailable so the
caller can fail closed; a missing answer never widens an audience. The contract
is ``discordia-infra/docs/contracts/realtime-gateway-v1.md``.
"""

from dataclasses import dataclass
from uuid import UUID

import httpx
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from app.core.config import ResilienceSettings, ServersSettings
from app.core.request_context import request_id_headers
from app.integrations.resilience import DependencyReads

_BATCH = 500


class LiveAudienceUnavailable(RuntimeError):
    """Servers could not give a current answer; the caller must not guess one."""


@dataclass(frozen=True, slots=True)
class ServerScope:
    """One membership a session socket may receive server-wide events for."""

    server_id: UUID
    membership_id: UUID
    live_seq: str


class _Scope(BaseModel):
    model_config = ConfigDict(extra="ignore")
    server_id: UUID
    membership_id: UUID
    live_seq: str = Field(pattern=r"^[1-9][0-9]{0,18}$")


class _Scopes(BaseModel):
    model_config = ConfigDict(extra="ignore")
    servers: list[_Scope]


class _Decision(BaseModel):
    model_config = ConfigDict(extra="ignore")
    allowed_user_ids: list[UUID]


class HttpLiveAudience:
    """Call the two Servers live-update decisions through the shared HTTP client.

    The lifespan owns the client. Requests carry only the runtime service
    credential and identifiers; no end-user token, session or payload data is
    forwarded, and the credential never appears in an error or log message.

    Both decisions are read-only, so they run through the shared Servers
    ``DependencyReads`` policy. A read whose retries ran out or that the open
    circuit rejected is ``LiveAudienceUnavailable`` like any other failure.
    """

    def __init__(
        self,
        settings: ServersSettings,
        client: httpx.AsyncClient,
        reads: DependencyReads | None = None,
    ) -> None:
        self._settings = settings
        self._client = client
        self._reads = reads or DependencyReads(
            "servers", ResilienceSettings(), settings.timeout_seconds
        )

    async def _post(self, path: str, body: dict[str, object]) -> bytes:
        """Return a successful response body or raise the single unavailable error."""
        if not self._settings.base_url or not self._settings.service_credential:
            raise LiveAudienceUnavailable("Servers live decisions are not configured")
        try:
            response = await self._reads.run(
                lambda: self._client.post(
                    self._settings.base_url.rstrip("/") + path,
                    headers={
                        self._settings.service_auth_header: self._settings.service_credential,
                        **request_id_headers(),
                    },
                    json=body,
                    timeout=self._settings.timeout_seconds,
                    follow_redirects=False,
                )
            )
        except httpx.HTTPError as error:
            raise LiveAudienceUnavailable("Servers live decision failed") from error
        if response.status_code != 200:
            raise LiveAudienceUnavailable("Servers live decision was rejected")
        return response.content

    async def scopes(self, user_id: UUID) -> list[ServerScope]:
        """List the user's active server memberships for a new session socket."""
        content = await self._post("/internal/v1/user-server-scopes", {"user_id": str(user_id)})
        try:
            parsed = _Scopes.model_validate_json(content)
        except (ValidationError, ValueError) as error:
            raise LiveAudienceUnavailable("Servers scopes were malformed") from error
        return [ServerScope(s.server_id, s.membership_id, s.live_seq) for s in parsed.servers]

    async def allowed(
        self,
        server_id: UUID,
        user_ids: set[UUID],
        *,
        permission: str | None = None,
        channel_id: UUID | None = None,
    ) -> set[UUID]:
        """Return the candidates Servers currently allows, asked in bounded batches.

        A user Servers does not name is denied. Any failed batch fails the whole
        decision: delivering to the batches that did answer would silently drop
        the event for the rest instead of letting the caller resync everyone.
        """
        selector: dict[str, object] = (
            {"permission": permission} if channel_id is None else {"channel_id": str(channel_id)}
        )
        ordered = sorted(user_ids, key=str)
        allowed: set[UUID] = set()
        for start in range(0, len(ordered), _BATCH):
            batch = ordered[start : start + _BATCH]
            content = await self._post(
                "/internal/v1/server-audience-decisions",
                {"server_id": str(server_id), "user_ids": [str(u) for u in batch], **selector},
            )
            try:
                decision = _Decision.model_validate_json(content)
            except (ValidationError, ValueError) as error:
                raise LiveAudienceUnavailable("Servers decision was malformed") from error
            allowed.update(set(decision.allowed_user_ids) & set(batch))
        return allowed
