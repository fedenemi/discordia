"""Call Servers to authorize channel mentions and resolve recipient users over HTTP."""

from collections.abc import Sequence
from typing import Any
from uuid import UUID

import httpx

from app.core.config import ResilienceSettings, ServersSettings
from app.core.request_context import request_id_headers
from app.integrations.resilience import DependencyReads
from app.modules.messages.mentions import (
    ChannelMentionDecisionResult,
    MentionsDeniedError,
    MentionsUnavailableError,
    MentionTarget,
)


class HttpChannelMentionDecisionsProvider:
    """Evaluate mention authority and recipient resolution against Servers (DIS-366).

    Reuses the lifespan HTTP client, service credential, and timeout from ServersSettings.
    Network timeouts, connection drops, and HTTP 5xx responses fail closed as
    `MentionsUnavailableError` without being converted to plain text or silently swallowed.

    The decision is read-only in Servers even though it is part of a send: it
    writes nothing there, so the request itself is safe to repeat and runs through
    the shared Servers ``DependencyReads`` policy. The message write that follows
    in MongoDB is outside that policy and is never retried by it.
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

    async def get_mention_decisions(
        self,
        user_id: UUID,
        server_id: UUID,
        channel_id: UUID,
        targets: Sequence[MentionTarget],
    ) -> ChannelMentionDecisionResult:
        """Require the exact targets and membership-aware audience before accepting a send.

        Legacy or malformed audiences fail closed through MentionsUnavailableError;
        a source incarnation is never inferred from a later authorization call.
        """
        if not self._settings.base_url:
            raise MentionsUnavailableError("Servers base URL is not configured")

        url = f"{self._settings.base_url.rstrip('/')}/internal/v1/channel-mention-decisions"
        headers: dict[str, str] = {"Content-Type": "application/json", **request_id_headers()}
        if self._settings.service_credential:
            headers[self._settings.service_auth_header] = self._settings.service_credential

        payload: dict[str, Any] = {
            "user_id": str(user_id),
            "server_id": str(server_id),
            "channel_id": str(channel_id),
            "targets": [t.model_dump(mode="json", exclude_none=True) for t in targets],
        }

        try:
            response = await self._reads.run(
                lambda: self._client.post(
                    url,
                    json=payload,
                    headers=headers,
                    timeout=self._settings.timeout_seconds,
                )
            )

            return self._read_decision(response, targets)

        except (httpx.HTTPError, ValueError) as exc:
            raise MentionsUnavailableError("Channel mentions temporarily unavailable") from exc

    @staticmethod
    def _read_decision(
        response: httpx.Response, targets: Sequence[MentionTarget]
    ) -> ChannelMentionDecisionResult:
        """Separate explicit author denial from malformed or mismatched authority responses.

        Pydantic validates the bounded unique source memberships before any caller
        can persist them. Echo checks reject valid but unrelated decisions.
        """
        if response.status_code == 404:
            try:
                data = response.json()
                if isinstance(data, dict) and data.get("allowed") is False:
                    raise MentionsDeniedError("Access denied to channel")
            except (ValueError, TypeError):
                pass
            raise MentionsUnavailableError("Unexpected 404 response from Servers")

        if response.status_code != 200:
            raise MentionsUnavailableError(f"Servers returned HTTP {response.status_code}")

        data = response.json()
        result = ChannelMentionDecisionResult.model_validate(data)

        if len(result.targets) != len(targets):
            raise ValueError("Mention decision targets count mismatch")

        for resp_t, req_t in zip(result.targets, targets, strict=True):
            if (resp_t.kind, resp_t.target_id) != (req_t.kind, req_t.target_id):
                raise ValueError("Target mismatch between request and response")

        return result
