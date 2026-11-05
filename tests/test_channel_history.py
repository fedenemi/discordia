"""Unit tests for the channel message history HTTP endpoint."""

from datetime import UTC, datetime
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from httpx import ASGITransport, AsyncClient

from app.core.factory import create_app
from app.integrations.channel_access import get_channel_access_verifier
from app.modules.messages.deps import get_message_service
from app.modules.messages.exceptions import ChannelStreamFencedError
from app.modules.messages.schemas import ChannelHistoryResponse, MessageResult


@pytest.fixture
def mock_message_service() -> AsyncMock:
    return AsyncMock()


@pytest.fixture
def mock_access_verifier() -> AsyncMock:
    verifier = AsyncMock()
    verifier.can_view_channel.return_value = True
    return verifier


@pytest.fixture
def client(mock_message_service: AsyncMock, mock_access_verifier: AsyncMock) -> AsyncClient:
    app = create_app()
    app.dependency_overrides[get_message_service] = lambda: mock_message_service
    app.dependency_overrides[get_channel_access_verifier] = lambda: mock_access_verifier
    transport = ASGITransport(app=app)
    return AsyncClient(transport=transport, base_url="http://test")


@pytest.mark.asyncio
async def test_get_history_missing_auth_header_returns_401(client: AsyncClient) -> None:
    channel_id = uuid4()
    response = await client.get(f"/api/v1/messages/channels/{channel_id}")
    assert response.status_code == 401
    assert response.json()["detail"] == "Invalid user identity"


@pytest.mark.asyncio
async def test_get_history_invalid_auth_header_returns_401(client: AsyncClient) -> None:
    channel_id = uuid4()
    response = await client.get(
        f"/api/v1/messages/channels/{channel_id}",
        headers={"X-Discordia-User-Id": "invalid-uuid"},
    )
    assert response.status_code == 401
    assert response.json()["detail"] == "Invalid user identity"


@pytest.mark.asyncio
async def test_get_history_access_denied_returns_403(
    client: AsyncClient,
    mock_access_verifier: AsyncMock,
) -> None:
    mock_access_verifier.can_view_channel.return_value = False
    channel_id = uuid4()
    user_id = uuid4()

    response = await client.get(
        f"/api/v1/messages/channels/{channel_id}",
        headers={"X-Discordia-User-Id": str(user_id)},
    )
    assert response.status_code == 403
    assert response.json()["detail"] == "Access denied to channel"
    mock_access_verifier.can_view_channel.assert_awaited_once_with(user_id, channel_id)


@pytest.mark.asyncio
async def test_get_history_empty_channel_returns_200(
    client: AsyncClient,
    mock_message_service: AsyncMock,
) -> None:
    channel_id = uuid4()
    user_id = uuid4()
    mock_message_service.get_channel_history.return_value = ChannelHistoryResponse(
        items=[],
        has_more=False,
        next_cursor=None,
    )

    response = await client.get(
        f"/api/v1/messages/channels/{channel_id}",
        headers={"X-Discordia-User-Id": str(user_id)},
    )
    assert response.status_code == 200
    data = response.json()
    assert data["items"] == []
    assert data["has_more"] is False
    assert data["next_cursor"] is None
    mock_message_service.get_channel_history.assert_awaited_once_with(
        channel_id,
        before=None,
        limit=50,
        user_id=user_id,
    )


@pytest.mark.asyncio
async def test_get_history_forwards_before_and_limit(
    client: AsyncClient,
    mock_message_service: AsyncMock,
) -> None:
    channel_id = uuid4()
    user_id = uuid4()
    mock_message_service.get_channel_history.return_value = ChannelHistoryResponse(
        items=[],
        has_more=False,
        next_cursor=None,
    )

    response = await client.get(
        f"/api/v1/messages/channels/{channel_id}?before=42&limit=25",
        headers={"X-Discordia-User-Id": str(user_id)},
    )
    assert response.status_code == 200
    mock_message_service.get_channel_history.assert_awaited_once_with(
        channel_id,
        before=42,
        limit=25,
        user_id=user_id,
    )


@pytest.mark.asyncio
async def test_get_history_returns_chronological_messages(
    client: AsyncClient,
    mock_message_service: AsyncMock,
) -> None:
    channel_id = uuid4()
    user_id = uuid4()
    server_id = uuid4()
    now = datetime.now(UTC)

    msg1 = MessageResult(
        id=uuid4(),
        server_id=server_id,
        channel_id=channel_id,
        author_id=user_id,
        client_message_id=uuid4(),
        sequence=1,
        content="First message",
        created_at=now,
    )
    msg2 = MessageResult(
        id=uuid4(),
        server_id=server_id,
        channel_id=channel_id,
        author_id=user_id,
        client_message_id=uuid4(),
        sequence=2,
        content="Second message",
        created_at=now,
    )

    mock_message_service.get_channel_history.return_value = ChannelHistoryResponse(
        items=[msg1, msg2],
        has_more=False,
        next_cursor=None,
    )

    response = await client.get(
        f"/api/v1/messages/channels/{channel_id}",
        headers={"X-Discordia-User-Id": str(user_id)},
    )
    assert response.status_code == 200
    items = response.json()["items"]
    assert len(items) == 2
    assert items[0]["sequence"] == 1
    assert items[0]["content"] == "First message"
    assert items[1]["sequence"] == 2
    assert items[1]["content"] == "Second message"


@pytest.mark.asyncio
@pytest.mark.parametrize("invalid_limit", [0, -1, 101, 500])
async def test_get_history_rejects_out_of_bounds_limit(
    client: AsyncClient,
    invalid_limit: int,
) -> None:
    channel_id = uuid4()
    response = await client.get(
        f"/api/v1/messages/channels/{channel_id}?limit={invalid_limit}",
        headers={"X-Discordia-User-Id": str(uuid4())},
    )
    assert response.status_code == 422


@pytest.mark.asyncio
@pytest.mark.parametrize("invalid_before", [0, -1, -100])
async def test_get_history_rejects_out_of_bounds_before(
    client: AsyncClient,
    invalid_before: int,
) -> None:
    channel_id = uuid4()
    response = await client.get(
        f"/api/v1/messages/channels/{channel_id}?before={invalid_before}",
        headers={"X-Discordia-User-Id": str(uuid4())},
    )
    assert response.status_code == 422


@pytest.mark.asyncio
async def test_get_history_fenced_channel_returns_404(
    client: AsyncClient,
    mock_message_service: AsyncMock,
) -> None:
    channel_id = uuid4()
    mock_message_service.get_channel_history.side_effect = ChannelStreamFencedError("Fenced")

    response = await client.get(
        f"/api/v1/messages/channels/{channel_id}",
        headers={"X-Discordia-User-Id": str(uuid4())},
    )
    assert response.status_code == 404
    assert response.json()["detail"] == "Channel not found or deleted"


@pytest.mark.asyncio
async def test_get_history_alias_endpoint_works(
    client: AsyncClient,
    mock_message_service: AsyncMock,
) -> None:
    channel_id = uuid4()
    user_id = uuid4()
    mock_message_service.get_channel_history.return_value = ChannelHistoryResponse(
        items=[],
        has_more=False,
        next_cursor=None,
    )

    response = await client.get(
        f"/api/v1/channels/{channel_id}/messages",
        headers={"X-Discordia-User-Id": str(user_id)},
    )
    assert response.status_code == 200
    assert response.json()["items"] == []
