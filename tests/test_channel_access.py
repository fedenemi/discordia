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
    session_id = uuid4()
    await consumer.simulate_membership_revocation(user_id)
    await consumer.simulate_session_revocation(user_id, session_id)
    handler.handle_membership_revocation.assert_awaited_once_with(user_id)
    handler.handle_session_revocation.assert_awaited_once_with(user_id, session_id)
    await consumer.stop()


@pytest.mark.asyncio
async def test_rabbitmq_revocation_consumer_declares_durable_instance_queue(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Retain revocations while one configured Communications instance is offline."""
    from unittest.mock import AsyncMock, MagicMock, call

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
    assert queue.bind.await_args_list == [
        call(exchange, routing_key="servers.membership_changed.v1"),
        call(exchange, routing_key="users.session_revoked.v1"),
        call(exchange, routing_key="servers.channel_deleted.v1"),
        call(exchange, routing_key="servers.server_deleted.v1"),
        call(exchange, routing_key="servers.permissions_changed.v1"),
    ]
    queue.consume.assert_awaited_once_with(consumer._on_message)


def _permissions_changed_event(*, user_id=None, server_id=None, access_version=4, restricted=True):
    """Build the complete DIS-216 invalidation contract for consumer tests."""
    return {
        "id": str(uuid4()),
        "type": "servers.permissions_changed.v1",
        "occurred_at": "2026-10-06T12:00:00Z",
        "payload": {
            "server_id": str(server_id or uuid4()),
            "user_id": str(user_id or uuid4()),
            "membership_id": str(uuid4()),
            "access_version": access_version,
            "permissions": ["send_messages", "speak"],
            "restricted": restricted,
            "effective_until": "2026-10-06T12:30:00Z" if restricted else None,
            "actor_id": str(uuid4()),
            "changed_at": "2026-10-06T12:00:00Z",
        },
    }


@pytest.mark.asyncio
@pytest.mark.parametrize("restricted", [True, False])
async def test_rabbitmq_revocation_consumer_dispatches_valid_permission_invalidation(
    restricted: bool,
) -> None:
    """A complete DIS-216 event selects the affected user and server for revalidation."""
    import json
    from unittest.mock import AsyncMock, MagicMock

    from app.core.config import RabbitMQSettings
    from app.integrations.rabbitmq import RabbitMQRevocationConsumer

    user_id, server_id = uuid4(), uuid4()
    handler = AsyncMock()
    settings = RabbitMQSettings(
        host="localhost",
        user="test",
        password="pwd",  # type: ignore[arg-type]
    )
    consumer = RabbitMQRevocationConsumer(settings, handler)
    message = MagicMock()
    message.routing_key = "servers.permissions_changed.v1"
    message.body = json.dumps(
        _permissions_changed_event(user_id=user_id, server_id=server_id, restricted=restricted)
    ).encode()
    message.process.return_value.__aenter__ = AsyncMock()
    message.process.return_value.__aexit__ = AsyncMock(return_value=False)

    await consumer._on_message(message)

    handler.handle_permissions_changed.assert_awaited_once_with(user_id, server_id)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("type", "servers.membership_changed.v1"),
        ("access_version", 0),
        ("permissions", ["speak"]),
        ("restricted", "true"),
        ("effective_until", "not-a-date"),
        ("actor_id", "not-a-uuid"),
    ],
)
async def test_rabbitmq_revocation_consumer_discards_malformed_permission_event(
    field: str, value: object
) -> None:
    """Poison invalidations never reach local enforcement or enter a retry loop."""
    import json
    from unittest.mock import AsyncMock, MagicMock

    from app.core.config import RabbitMQSettings
    from app.integrations.rabbitmq import RabbitMQRevocationConsumer

    event = _permissions_changed_event()
    if field == "type":
        event[field] = value
    else:
        event["payload"][field] = value
    handler = AsyncMock()
    settings = RabbitMQSettings(
        host="localhost",
        user="test",
        password="pwd",  # type: ignore[arg-type]
    )
    consumer = RabbitMQRevocationConsumer(settings, handler)
    message = MagicMock()
    message.routing_key = "servers.permissions_changed.v1"
    message.body = json.dumps(event).encode()
    message.process.return_value.__aenter__ = AsyncMock()
    message.process.return_value.__aexit__ = AsyncMock(return_value=False)

    await consumer._on_message(message)

    message.process.assert_called_once_with(requeue=True)
    handler.handle_permissions_changed.assert_not_awaited()


@pytest.mark.asyncio
async def test_rabbitmq_revocation_consumer_requeues_permission_handler_failure() -> None:
    """A valid invalidation remains pending until local voice revalidation succeeds."""
    import json
    from unittest.mock import AsyncMock, MagicMock

    from app.core.config import RabbitMQSettings
    from app.integrations.rabbitmq import RabbitMQRevocationConsumer

    handler = AsyncMock()
    handler.handle_permissions_changed.side_effect = RuntimeError("voice cleanup failed")
    settings = RabbitMQSettings(
        host="localhost",
        user="test",
        password="pwd",  # type: ignore[arg-type]
    )
    consumer = RabbitMQRevocationConsumer(settings, handler)
    message = MagicMock()
    message.routing_key = "servers.permissions_changed.v1"
    message.body = json.dumps(_permissions_changed_event()).encode()
    message.process.return_value.__aenter__ = AsyncMock()
    message.process.return_value.__aexit__ = AsyncMock(return_value=False)

    with pytest.raises(RuntimeError, match="voice cleanup failed"):
        await consumer._on_message(message)

    message.process.assert_called_once_with(requeue=True)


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


async def test_unread_visibility_aggregates_all_current_pages_without_changing_chat_api():
    """T4 / AC2: reuse the authenticated endpoint and retain membership evidence."""
    import httpx

    from tests.unread_support import CHANNEL, MEMBERSHIP, SERVER, USER, ServersHTTP

    authority = ServersHTTP()
    extra = uuid4()
    common = {
        "allowed": True,
        "server_id": str(SERVER),
        "membership_id": str(MEMBERSHIP),
        "access_version": 9,
    }
    authority.responses = [
        httpx.Response(
            200,
            json={
                **common,
                "text_channel_ids": [str(CHANNEL)],
                "next_cursor": "opaque-position",
            },
        ),
        httpx.Response(
            200,
            json={
                **common,
                "text_channel_ids": [str(extra)],
                "next_cursor": None,
            },
        ),
    ]
    try:
        decision = await authority.verifier.get_server_visibility(USER, SERVER)
        assert decision.server_id == SERVER and decision.membership_id == MEMBERSHIP
        assert decision.access_version == 9
        assert set(decision.text_channel_ids) == {CHANNEL, extra}
        assert authority.calls[1]["cursor"] == "opaque-position"
        assert all(body["limit"] == 100 for body in authority.calls)
        assert await authority.verifier.can_view_channel(USER, CHANNEL, SERVER)
        assert await authority.verifier.can_send_message(USER, CHANNEL, SERVER)
        full = await authority.verifier.get_channel_decision(USER, CHANNEL, SERVER)
        assert full.membership_id == MEMBERSHIP and full.text_channel is True
    finally:
        await authority.client.aclose()


async def test_unread_authority_distinguishes_denial_from_unavailable_provider():
    """T4 / AC2: fail closed without treating an unavailable provider as departure."""
    from app.integrations.channel_access import ChannelAccessUnavailable
    from tests.unread_support import CHANNEL, SERVER, USER, ServersHTTP

    authority = ServersHTTP()
    key = (str(USER), str(SERVER))
    try:
        authority.denied.add(key)
        assert await authority.verifier.get_server_visibility(USER, SERVER) is None
        assert await authority.verifier.get_channel_decision(USER, CHANNEL, SERVER) is None
        authority.denied.clear()
        authority.unavailable.add(key)
        with pytest.raises(ChannelAccessUnavailable):
            await authority.verifier.get_server_visibility(USER, SERVER)
        with pytest.raises(ChannelAccessUnavailable):
            await authority.verifier.get_channel_decision(USER, CHANNEL, SERVER)
        assert await authority.verifier.can_view_channel(USER, CHANNEL, SERVER) is False
    finally:
        await authority.client.aclose()


@pytest.mark.parametrize(
    "failure", ["membership", "access-version", "server", "cursor", "oversize"]
)
async def test_unread_visibility_never_admits_inconsistent_or_unbounded_pages(failure):
    import httpx

    from app.integrations.channel_access import ChannelAccessUnavailable
    from tests.unread_support import CHANNEL, MEMBERSHIP, SERVER, USER, ServersHTTP

    authority = ServersHTTP()
    page = {
        "allowed": True,
        "server_id": str(SERVER),
        "membership_id": str(MEMBERSHIP),
        "access_version": 1,
        "text_channel_ids": [str(CHANNEL)],
        "next_cursor": "same-position",
    }
    final = {**page, "next_cursor": None}
    if failure == "membership":
        final["membership_id"] = str(uuid4())
    elif failure == "access-version":
        final["access_version"] = 2
    elif failure == "server":
        final["server_id"] = str(uuid4())
    elif failure == "cursor":
        final["next_cursor"] = "same-position"
    else:
        final["text_channel_ids"] = [str(uuid4()) for _ in range(101)]
    authority.responses = [httpx.Response(200, json=page), httpx.Response(200, json=final)]
    try:
        with pytest.raises(ChannelAccessUnavailable):
            await authority.verifier.get_server_visibility(USER, SERVER)
        assert len(authority.calls) <= 3
    finally:
        await authority.client.aclose()


async def test_standalone_chat_fallback_cannot_authorize_unread_scopes():
    """The permissive messaging fallback is not a Notifications authority."""
    from app.integrations.channel_access import ChannelAccessUnavailable

    verifier = DefaultChannelAccessVerifier()
    assert await verifier.can_view_channel(uuid4(), uuid4()) is True
    with pytest.raises(ChannelAccessUnavailable):
        await verifier.get_server_visibility(uuid4(), uuid4())
