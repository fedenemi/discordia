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
async def test_default_channel_access_verifier_admits_without_known_server() -> None:
    """Standalone admission carries no owning server for server-scoped enforcement."""
    from app.integrations.channel_access import ChannelAccessAdmission

    admission = await DefaultChannelAccessVerifier().resolve_view_admission(uuid4(), uuid4())
    assert admission == ChannelAccessAdmission(server_id=None, access_version=None)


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
async def test_http_verifier_resolve_view_admission_reports_owning_server() -> None:
    """One decision both admits the view and identifies the owning server."""
    from unittest.mock import AsyncMock

    import httpx

    from app.core.config import ServersSettings
    from app.integrations.channel_access import (
        ChannelAccessAdmission,
        HttpServersChannelAccessVerifier,
    )

    settings = ServersSettings(base_url="http://servers:8000")
    mock_client = AsyncMock(spec=httpx.AsyncClient)
    verifier = HttpServersChannelAccessVerifier(settings, client=mock_client)

    user_id = uuid4()
    channel_id = uuid4()
    server_id = uuid4()

    mock_client.post.return_value = httpx.Response(
        200,
        json={
            "allowed": True,
            "server_id": str(server_id),
            "access_version": 7,
            "text_channel": True,
        },
    )
    assert await verifier.resolve_view_admission(user_id, channel_id) == ChannelAccessAdmission(
        server_id=server_id,
        access_version=7,
    )

    mock_client.post.return_value = httpx.Response(200, json={"allowed": False})
    assert await verifier.resolve_view_admission(user_id, channel_id) is None

    mock_client.post.return_value = httpx.Response(200, json={"allowed": True, "access_version": 7})
    assert await verifier.resolve_view_admission(user_id, channel_id) is None

    mock_client.post.return_value = httpx.Response(
        200, json={"allowed": True, "server_id": str(server_id)}
    )
    assert await verifier.resolve_view_admission(user_id, channel_id) is None

    mock_client.post.return_value = httpx.Response(
        200,
        json={
            "allowed": True,
            "server_id": str(server_id),
            "access_version": 0,
        },
    )
    assert await verifier.resolve_view_admission(user_id, channel_id) is None

    mock_client.post.return_value = httpx.Response(404, json={"allowed": False})
    assert await verifier.resolve_view_admission(user_id, channel_id) is None

    # One admission resolves with exactly one synchronous Servers decision.
    assert mock_client.post.await_count == 6


@pytest.mark.asyncio
async def test_http_verifier_scopes_versioned_text_and_voice_admissions() -> None:
    """A write grant must match the requested server and the channel kind."""
    from unittest.mock import AsyncMock

    import httpx

    from app.core.config import ServersSettings
    from app.integrations.channel_access import (
        ChannelAccessAdmission,
        HttpServersChannelAccessVerifier,
    )

    mock_client = AsyncMock(spec=httpx.AsyncClient)
    verifier = HttpServersChannelAccessVerifier(
        ServersSettings(base_url="http://servers:8000"),
        client=mock_client,
    )
    user_id, channel_id, server_id = uuid4(), uuid4(), uuid4()
    response = {
        "allowed": True,
        "server_id": str(server_id),
        "access_version": 9,
        "text_channel": True,
    }

    mock_client.post.return_value = httpx.Response(200, json=response)
    assert await verifier.resolve_send_admission(
        user_id, channel_id, server_id
    ) == ChannelAccessAdmission(server_id=server_id, access_version=9)

    mock_client.post.return_value = httpx.Response(200, json=response | {"text_channel": False})
    assert await verifier.resolve_send_admission(user_id, channel_id, server_id) is None

    mock_client.post.return_value = httpx.Response(200, json=response | {"server_id": str(uuid4())})
    assert await verifier.resolve_send_admission(user_id, channel_id, server_id) is None

    mock_client.post.return_value = httpx.Response(200, json=response | {"text_channel": False})
    assert await verifier.resolve_voice_admission(
        user_id, channel_id, server_id
    ) == ChannelAccessAdmission(server_id=server_id, access_version=9)

    mock_client.post.return_value = httpx.Response(200, json=response)
    assert await verifier.resolve_voice_admission(user_id, channel_id, server_id) is None


@pytest.mark.asyncio
async def test_memory_revocation_consumer_dispatch() -> None:
    from unittest.mock import AsyncMock

    from app.integrations.rabbitmq import MemoryRevocationConsumer

    handler = AsyncMock()
    consumer = MemoryRevocationConsumer(handler)
    await consumer.start()

    user_id = uuid4()
    session_id = uuid4()
    await consumer.simulate_membership_revocation(user_id)
    await consumer.simulate_session_revocation(user_id, session_id)
    handler.handle_membership_revocation.assert_awaited_once_with(user_id)
    handler.handle_session_revocation.assert_awaited_once_with(user_id, session_id)

    server_id = uuid4()
    await consumer.simulate_server_access_changed(server_id, suspended=True, access_version=4)
    handler.handle_server_access_changed.assert_awaited_once_with(
        server_id, suspended=True, access_version=4
    )
    await consumer.stop()


@pytest.mark.asyncio
async def test_rabbitmq_revocation_consumer_declares_durable_instance_queue(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Retain revocations while one configured Communications instance is offline."""
    from unittest.mock import AsyncMock, MagicMock

    from app.core.config import RabbitMQSettings
    from app.integrations.rabbitmq import RabbitMQRevocationConsumer

    settings = RabbitMQSettings(
        host="localhost",
        user="test",
        password="pwd",  # type: ignore[arg-type]
        revocation_queue_name="discordia.communications.revocations.blue",
        tls=True,
    )
    connection = MagicMock()
    connection.is_closed = False
    channel = AsyncMock()
    exchange = MagicMock()
    queue = AsyncMock()
    connection.channel = AsyncMock(return_value=channel)
    channel.declare_exchange.return_value = exchange
    channel.declare_queue.return_value = queue

    connect = AsyncMock(return_value=connection)
    monkeypatch.setattr("aio_pika.connect_robust", connect)
    consumer = RabbitMQRevocationConsumer(settings, AsyncMock())
    await consumer.start()

    assert connect.await_args.kwargs["ssl"] is True

    channel.declare_queue.assert_awaited_once_with(
        name="discordia.communications.revocations.blue",
        durable=True,
        exclusive=False,
        auto_delete=False,
    )
    assert queue.bind.await_count == 4
    queue.consume.assert_awaited_once_with(consumer._on_message)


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
    handler.handle_membership_revocation.assert_awaited_once_with(user_id)
    handler.reset_mock()

    # 2. servers.membership_changed.v1 with present: True -> ignored
    msg2 = MagicMock()
    msg2.routing_key = "servers.membership_changed.v1"
    msg2.body = json.dumps({"payload": {"user_id": str(user_id), "present": True}}).encode()
    msg2.process.return_value.__aenter__ = AsyncMock()
    msg2.process.return_value.__aexit__ = AsyncMock()

    await consumer._on_message(msg2)
    handler.handle_membership_revocation.assert_not_awaited()
    handler.handle_session_revocation.assert_not_awaited()

    # 3. users.session_revoked.v1 -> triggers revocation
    msg3 = MagicMock()
    msg3.routing_key = "users.session_revoked.v1"
    session_id = uuid4()
    msg3.body = json.dumps(
        {"payload": {"user_id": str(user_id), "session_id": str(session_id)}}
    ).encode()
    msg3.process.return_value.__aenter__ = AsyncMock()
    msg3.process.return_value.__aexit__ = AsyncMock()

    await consumer._on_message(msg3)
    handler.handle_session_revocation.assert_awaited_once_with(user_id, session_id)


@pytest.mark.asyncio
async def test_rabbitmq_revocation_consumer_dispatches_access_changed() -> None:
    """A validated suspension envelope reaches the handler with its version fence."""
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

    def access_changed_message(payload: dict) -> MagicMock:
        message = MagicMock()
        message.routing_key = "servers.access_changed.v1"
        message.body = json.dumps(
            {
                "id": str(uuid4()),
                "type": "servers.access_changed.v1",
                "occurred_at": "2026-10-05T12:00:00Z",
                "payload": payload,
            }
        ).encode()
        message.process.return_value.__aenter__ = AsyncMock()
        message.process.return_value.__aexit__ = AsyncMock(return_value=False)
        return message

    server_id = uuid4()
    valid_payload = {
        "server_id": str(server_id),
        "access_version": 7,
        "suspended": True,
        "actor_user_id": str(uuid4()),
        "acted_at": "2026-10-05T12:00:00Z",
    }
    await consumer._on_message(access_changed_message(valid_payload))
    handler.handle_server_access_changed.assert_awaited_once_with(
        server_id, suspended=True, access_version=7
    )
    handler.reset_mock()

    reactivation = dict(valid_payload, suspended=False, access_version=8)
    await consumer._on_message(access_changed_message(reactivation))
    handler.handle_server_access_changed.assert_awaited_once_with(
        server_id, suspended=False, access_version=8
    )
    handler.reset_mock()

    # A valid event whose local cleanup fails must escape the process context so
    # RabbitMQ requeues it; handler errors are not poison-contract errors.
    handler.handle_server_access_changed.side_effect = ValueError("cleanup failed")
    with pytest.raises(ValueError, match="cleanup failed"):
        await consumer._on_message(access_changed_message(valid_payload))
    handler.handle_server_access_changed.side_effect = None
    handler.reset_mock()

    # A naive timestamp violates the shared event wire contract and is discarded.
    naive = dict(valid_payload, acted_at="2026-10-05T12:00:00")
    await consumer._on_message(access_changed_message(naive))
    handler.handle_server_access_changed.assert_not_awaited()

    # A missing version fence cannot be applied safely and is discarded.
    unfenced = {
        "server_id": str(server_id),
        "suspended": True,
        "actor_user_id": str(uuid4()),
        "acted_at": "2026-10-05T12:00:00Z",
    }
    await consumer._on_message(access_changed_message(unfenced))
    handler.handle_server_access_changed.assert_not_awaited()


@pytest.mark.asyncio
async def test_rabbitmq_revocation_consumer_requeues_handler_failure() -> None:
    """A transient eviction failure must not acknowledge a valid revocation."""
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
    handler.handle_session_revocation.side_effect = RuntimeError("socket cleanup failed")
    consumer = RabbitMQRevocationConsumer(settings, handler)
    user_id = uuid4()
    message = MagicMock()
    message.routing_key = "users.session_revoked.v1"
    session_id = uuid4()
    message.body = json.dumps(
        {"payload": {"user_id": str(user_id), "session_id": str(session_id)}}
    ).encode()
    message.process.return_value.__aenter__ = AsyncMock()
    message.process.return_value.__aexit__ = AsyncMock(return_value=False)

    with pytest.raises(RuntimeError, match="socket cleanup failed"):
        await consumer._on_message(message)

    message.process.assert_called_once_with(requeue=True)
    handler.handle_session_revocation.assert_awaited_once_with(user_id, session_id)


@pytest.mark.asyncio
async def test_rabbitmq_revocation_consumer_discards_malformed_event() -> None:
    """A poison event is consumed so it cannot create an infinite retry loop."""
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
    message = MagicMock()
    message.routing_key = "users.session_revoked.v1"
    message.body = b"not-json"
    message.process.return_value.__aenter__ = AsyncMock()
    message.process.return_value.__aexit__ = AsyncMock(return_value=False)

    await consumer._on_message(message)

    message.process.assert_called_once_with(requeue=True)
    handler.handle_session_revocation.assert_not_awaited()


@pytest.mark.asyncio
async def test_rabbitmq_revocation_consumer_discards_non_string_user_id() -> None:
    """A structurally invalid UUID field must not become an infinite retry."""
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
    message = MagicMock()
    message.routing_key = "users.session_revoked.v1"
    message.body = json.dumps({"payload": {"user_id": 123}}).encode()
    message.process.return_value.__aenter__ = AsyncMock()
    message.process.return_value.__aexit__ = AsyncMock(return_value=False)

    await consumer._on_message(message)

    handler.handle_session_revocation.assert_not_awaited()


@pytest.mark.asyncio
async def test_rabbitmq_revocation_consumer_discards_missing_session_id() -> None:
    """A session event without its enforcement key is malformed and not applied."""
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
    message = MagicMock()
    message.routing_key = "users.session_revoked.v1"
    message.body = json.dumps({"payload": {"user_id": str(uuid4())}}).encode()
    message.process.return_value.__aenter__ = AsyncMock()
    message.process.return_value.__aexit__ = AsyncMock(return_value=False)

    await consumer._on_message(message)

    handler.handle_session_revocation.assert_not_awaited()
