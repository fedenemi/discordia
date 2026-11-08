"""Read exact message-report metadata from Communications over internal HTTP.

This adapter sends only server/channel/message identifiers and the configured
service credential. It accepts one strict content-free response, treats the
provider's neutral 404 as an unavailable target, and maps transport, timeout,
unexpected status, or malformed-success failures to one safe availability error.
It never retries automatically because the read is cheap to repeat at the request
level and hidden retries would extend the bounded command deadline.
"""

from uuid import UUID

import httpx
from pydantic import AwareDatetime, BaseModel, ConfigDict

from app.modules.community.reports import (
    MessageReportTarget,
    MessageReportTargetNotFoundError,
    MessageReportTargetProviderError,
)

MESSAGE_REPORT_TARGET_PATH = "/internal/v1/message-report-target-decisions"


class _MessageReportTargetResponse(BaseModel):
    """Reject additive or malformed provider data at the ownership boundary."""

    model_config = ConfigDict(extra="forbid")

    server_id: UUID
    channel_id: UUID
    message_id: UUID
    author_user_id: UUID
    message_created_at: AwareDatetime


class HttpMessageReportTargetReader:
    """Use one process-owned HTTP client and a runtime-only service credential.

    The client owns connection pooling and is closed by the application lifespan.
    The credential and any upstream body stay out of errors and logs. Echoed scope
    must exactly match the request so a provider or routing defect cannot attach
    one message's author metadata to another report.
    """

    def __init__(
        self,
        client: httpx.AsyncClient,
        service_auth_header: str,
        service_credential: str,
    ) -> None:
        self._client = client
        self._service_auth_header = service_auth_header
        self._service_credential = service_credential

    async def read(
        self, server_id: UUID, channel_id: UUID, message_id: UUID
    ) -> MessageReportTarget:
        """Return validated metadata or one of the two stable provider failures."""
        try:
            response = await self._client.post(
                MESSAGE_REPORT_TARGET_PATH,
                headers={self._service_auth_header: self._service_credential},
                json={
                    "server_id": str(server_id),
                    "channel_id": str(channel_id),
                    "message_id": str(message_id),
                },
            )
        except httpx.HTTPError as exc:
            raise MessageReportTargetProviderError from exc

        if response.status_code == 404:
            raise MessageReportTargetNotFoundError
        if response.status_code != 200:
            raise MessageReportTargetProviderError
        try:
            payload = _MessageReportTargetResponse.model_validate(response.json())
        except (ValueError, TypeError) as exc:
            raise MessageReportTargetProviderError from exc
        if (
            payload.server_id != server_id
            or payload.channel_id != channel_id
            or payload.message_id != message_id
        ):
            raise MessageReportTargetProviderError
        return MessageReportTarget(
            type="message",
            channel_id=payload.channel_id,
            message_id=payload.message_id,
            author_user_id=payload.author_user_id,
            message_created_at=payload.message_created_at,
        )
