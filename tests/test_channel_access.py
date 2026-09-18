"""Unit tests for channel access verifier and gateway identity dependency."""

from unittest.mock import MagicMock
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException

from app.integrations.channel_access import (
    DefaultChannelAccessVerifier,
    get_channel_access_verifier,
)
from app.modules.messages.deps import get_current_user_id, get_message_service


@pytest.mark.asyncio
async def test_default_channel_access_verifier_admits() -> None:
    verifier = get_channel_access_verifier()
    assert isinstance(verifier, DefaultChannelAccessVerifier)
    assert await verifier.can_view_channel(uuid4(), uuid4()) is True
    assert await verifier.can_send_message(uuid4(), uuid4()) is True


@pytest.mark.asyncio
async def test_get_current_user_id_accepts_valid_uuid() -> None:
    raw_id = "12345678-1234-5678-1234-567812345678"
    user_id = await get_current_user_id(x_discordia_user_id=raw_id)
    assert user_id == UUID(raw_id)


@pytest.mark.asyncio
@pytest.mark.parametrize("invalid_id", [None, "", "not-a-uuid", "123", "   "])
async def test_get_current_user_id_rejects_invalid_uuid(invalid_id: str | None) -> None:

    with pytest.raises(HTTPException) as exc_info:
        await get_current_user_id(x_discordia_user_id=invalid_id)
    assert exc_info.value.status_code == 401
    assert exc_info.value.detail == "Invalid user identity"


@pytest.mark.asyncio
async def test_get_message_service_resolves_from_app_state() -> None:
    mock_request = MagicMock()
    mock_request.app.state.mongo_database = MagicMock()
    mock_request.app.state.mongo_client = MagicMock()

    service = await get_message_service(mock_request)
    assert service._database == mock_request.app.state.mongo_database
    assert service._client == mock_request.app.state.mongo_client


@pytest.mark.asyncio
async def test_http_servers_channel_access_verifier_admits_and_denies() -> None:
    from unittest.mock import AsyncMock

    import httpx

    from app.core.config import ServersSettings
    from app.integrations.channel_access import HttpServersChannelAccessVerifier

    settings = ServersSettings(
        base_url="http://servers:8000",
        channel_access_path="/internal/v1/channel-access-decisions",
        service_auth_header="X-Service-Auth",
        service_credential="secret-token",
    )

    mock_client = AsyncMock(spec=httpx.AsyncClient)
    verifier = HttpServersChannelAccessVerifier(settings, client=mock_client)

    user_id = uuid4()
    channel_id = uuid4()
    server_id = uuid4()

    # 1. 200 with allowed: True
    mock_client.post.return_value = httpx.Response(200, json={"allowed": True})
    assert await verifier.can_view_channel(user_id, channel_id, server_id) is True
    assert await verifier.can_send_message(user_id, channel_id, server_id) is True

    # 2. 200 with allowed: False
    mock_client.post.return_value = httpx.Response(200, json={"allowed": False})
    assert await verifier.can_view_channel(user_id, channel_id, server_id) is False
    assert await verifier.can_send_message(user_id, channel_id, server_id) is False

    # 3. 403 Forbidden
    mock_client.post.return_value = httpx.Response(403)
    assert await verifier.can_view_channel(user_id, channel_id) is False

    # 4. 404 Not Found
    mock_client.post.return_value = httpx.Response(404)
    assert await verifier.can_view_channel(user_id, channel_id) is False

    # 5. 500 Unexpected status
    mock_client.post.return_value = httpx.Response(500)
    assert await verifier.can_view_channel(user_id, channel_id) is False

    # 6. Transport / Network error
    mock_client.post.side_effect = httpx.ConnectError("Failed to connect")
    assert await verifier.can_view_channel(user_id, channel_id) is False


@pytest.mark.asyncio
async def test_memory_revocation_consumer_dispatch() -> None:
    from unittest.mock import AsyncMock

    from app.integrations.rabbitmq import MemoryRevocationConsumer

    handler = AsyncMock()
    consumer = MemoryRevocationConsumer(handler)
    await consumer.start()

    user_id = uuid4()
    await consumer.simulate_revocation(user_id)
    handler.handle_revocation.assert_awaited_once_with(user_id)
    await consumer.stop()


@pytest.mark.asyncio
async def test_rabbitmq_revocation_consumer_on_message() -> None:
    import json
    from unittest.mock import AsyncMock, MagicMock

    from app.core.config import RabbitMQSettings
    from app.integrations.rabbitmq import RabbitMQRevocationConsumer

    settings = RabbitMQSettings(
        host="localhost",
        user="test",
        password="pwd",  # type: ignore[arg-type]
    )
    handler = AsyncMock()
    consumer = RabbitMQRevocationConsumer(settings, handler)

    user_id = uuid4()

    # 1. servers.membership_changed.v1 with present: False -> triggers revocation
    msg1 = MagicMock()
    msg1.routing_key = "servers.membership_changed.v1"
    msg1.body = json.dumps({"payload": {"user_id": str(user_id), "present": False}}).encode()
    msg1.process.return_value.__aenter__ = AsyncMock()
    msg1.process.return_value.__aexit__ = AsyncMock()

    await consumer._on_message(msg1)
    handler.handle_revocation.assert_awaited_once_with(user_id)
    handler.reset_mock()

    # 2. servers.membership_changed.v1 with present: True -> ignored
    msg2 = MagicMock()
    msg2.routing_key = "servers.membership_changed.v1"
    msg2.body = json.dumps({"payload": {"user_id": str(user_id), "present": True}}).encode()
    msg2.process.return_value.__aenter__ = AsyncMock()
    msg2.process.return_value.__aexit__ = AsyncMock()

    await consumer._on_message(msg2)
    handler.handle_revocation.assert_not_awaited()

    # 3. users.session_revoked.v1 -> triggers revocation
    msg3 = MagicMock()
    msg3.routing_key = "users.session_revoked.v1"
    msg3.body = json.dumps({"payload": {"user_id": str(user_id)}}).encode()
    msg3.process.return_value.__aenter__ = AsyncMock()
    msg3.process.return_value.__aexit__ = AsyncMock()

    await consumer._on_message(msg3)
    handler.handle_revocation.assert_awaited_once_with(user_id)
