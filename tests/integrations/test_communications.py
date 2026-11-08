"""Verify the strict content-free Communications message-target adapter."""

from datetime import UTC, datetime
from uuid import UUID

import httpx
import pytest

from app.integrations.communications import (
    MESSAGE_REPORT_TARGET_PATH,
    HttpMessageReportTargetReader,
)
from app.modules.community.reports import (
    MessageReportTarget,
    MessageReportTargetNotFoundError,
    MessageReportTargetProviderError,
)

SERVER = UUID("00000000-0000-4000-8000-000000000001")
CHANNEL = UUID("00000000-0000-4000-8000-000000000002")
MESSAGE = UUID("00000000-0000-4000-8000-000000000003")
AUTHOR = UUID("00000000-0000-4000-8000-000000000004")
CREATED = datetime(2026, 11, 7, 12, tzinfo=UTC)


def successful_payload() -> dict[str, str]:
    return {
        "server_id": str(SERVER),
        "channel_id": str(CHANNEL),
        "message_id": str(MESSAGE),
        "author_user_id": str(AUTHOR),
        "message_created_at": CREATED.isoformat(),
    }


@pytest.mark.asyncio
async def test_reader_sends_exact_scope_and_internal_credential() -> None:
    async def transport(request: httpx.Request) -> httpx.Response:
        assert request.url.path == MESSAGE_REPORT_TARGET_PATH
        assert request.headers["X-Service-Authorization"] == "test-credential"
        assert request.read() == (
            b'{"server_id":"00000000-0000-4000-8000-000000000001",'
            b'"channel_id":"00000000-0000-4000-8000-000000000002",'
            b'"message_id":"00000000-0000-4000-8000-000000000003"}'
        )
        return httpx.Response(200, json=successful_payload())

    async with httpx.AsyncClient(
        base_url="http://communications",
        transport=httpx.MockTransport(transport),
    ) as client:
        result = await HttpMessageReportTargetReader(
            client, "X-Service-Authorization", "test-credential"
        ).read(SERVER, CHANNEL, MESSAGE)

    assert result == MessageReportTarget(
        type="message",
        channel_id=CHANNEL,
        message_id=MESSAGE,
        author_user_id=AUTHOR,
        message_created_at=CREATED,
    )


@pytest.mark.asyncio
async def test_reader_maps_neutral_not_found() -> None:
    async with httpx.AsyncClient(
        base_url="http://communications",
        transport=httpx.MockTransport(lambda request: httpx.Response(404, json={})),
    ) as client:
        with pytest.raises(MessageReportTargetNotFoundError):
            await HttpMessageReportTargetReader(client, "X-Internal", "secret").read(
                SERVER, CHANNEL, MESSAGE
            )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "response",
    [
        httpx.Response(503, json={"detail": "unavailable"}),
        httpx.Response(200, content=b"not-json"),
        httpx.Response(200, json={**successful_payload(), "content": "must not cross"}),
        httpx.Response(200, json={**successful_payload(), "server_id": str(AUTHOR)}),
    ],
)
async def test_reader_rejects_unavailable_or_invalid_responses(response) -> None:
    async with httpx.AsyncClient(
        base_url="http://communications",
        transport=httpx.MockTransport(lambda request: response),
    ) as client:
        with pytest.raises(MessageReportTargetProviderError):
            await HttpMessageReportTargetReader(client, "X-Internal", "secret").read(
                SERVER, CHANNEL, MESSAGE
            )


@pytest.mark.asyncio
async def test_reader_maps_network_failure_without_exposing_details() -> None:
    def transport(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("private provider detail", request=request)

    async with httpx.AsyncClient(
        base_url="http://communications",
        transport=httpx.MockTransport(transport),
    ) as client:
        with pytest.raises(MessageReportTargetProviderError) as error:
            await HttpMessageReportTargetReader(client, "X-Internal", "secret").read(
                SERVER, CHANNEL, MESSAGE
            )

    assert str(error.value) == ""
