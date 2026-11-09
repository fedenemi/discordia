"""Unit tests for realtime WebSocket messaging and event delivery."""

import json
from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.integrations.channel_access import (
    ChannelAccessAdmission,
    ChannelAccessVerifier,
    get_channel_access_verifier,
)
from app.main import app
from app.modules.messages.deps import get_message_service
from app.modules.messages.exceptions import (
    ChannelStreamFencedError,
    MessageEditUnavailableError,
    MessageNotFoundError,
)
from app.modules.messages.schemas import MessageResult
from app.modules.realtime.adapter import FanoutPublishError, MemoryFanoutAdapter
from app.modules.realtime.manager import ConnectionManager
from app.modules.realtime.router import (
    _handle_edit_message,
    _handle_send_message,
    get_connection_manager,
)
from app.modules.realtime.schemas import MessageDeletedEvent, MessageUpdatedEvent

DEFAULT_AUTH_HEADERS = {
    "X-Discordia-User-Id": "00000000-0000-0000-0000-000000000001",
    "X-Discordia-Session-Id": "00000000-0000-0000-0000-000000000002",
}


class _WebSocketStub:
    def __init__(self, send_json: AsyncMock) -> None:
        self.send_json = send_json


def test_mutation_events_keep_original_identity_and_hide_deleted_text() -> None:
    message_id = uuid4()
    channel_id = uuid4()
    created_at = datetime(2026, 9, 9, tzinfo=UTC)
    changed_at = datetime(2026, 9, 10, tzinfo=UTC)
    base = {
        "id": message_id,
        "server_id": uuid4(),
        "channel_id": channel_id,
        "author_id": uuid4(),
        "client_message_id": uuid4(),
        "sequence": 12,
        "created_at": created_at,
        "edited_at": changed_at,
        "revision": 1,
    }
    updated = MessageUpdatedEvent(
        channel_id=channel_id,
        message=MessageResult(**base, content="Corrected"),
    )
    deleted = MessageDeletedEvent(
        channel_id=channel_id,
        message=MessageResult(**base, content=None, deleted_at=changed_at),
    )
    deleted_without_prior_edit = MessageDeletedEvent(
        channel_id=channel_id,
        message=MessageResult(
            **{**base, "edited_at": None},
            content=None,
            deleted_at=changed_at,
        ),
    )

    updated_json = updated.model_dump(mode="json")
    deleted_json = deleted.model_dump(mode="json")
    assert updated_json["type"] == "message_updated"
    assert deleted_json["type"] == "message_deleted"
    assert updated_json["channel_id"] == deleted_json["channel_id"] == str(channel_id)
    assert updated_json["message"]["id"] == deleted_json["message"]["id"] == str(message_id)
    assert updated_json["message"]["sequence"] == deleted_json["message"]["sequence"] == 12
    assert updated_json["message"]["revision"] == deleted_json["message"]["revision"] == 1
    assert updated_json["message"]["content"] == "Corrected"
    assert deleted_json["message"]["content"] is None
    assert deleted_json["message"]["deleted_at"] is not None
    assert deleted_without_prior_edit.message.edited_at is None


def test_mutation_events_reject_wrong_state_or_channel() -> None:
    channel_id = uuid4()
    active = MessageResult(
        id=uuid4(),
        server_id=uuid4(),
        channel_id=channel_id,
        author_id=uuid4(),
        client_message_id=uuid4(),
        sequence=1,
        content="Still active",
        created_at=datetime(2026, 9, 9, tzinfo=UTC),
    )

    with pytest.raises(ValueError, match="edited active"):
        MessageUpdatedEvent(channel_id=channel_id, message=active)
    with pytest.raises(ValueError, match="tombstone"):
        MessageDeletedEvent(channel_id=channel_id, message=active)
    with pytest.raises(ValueError, match="Event channel"):
        MessageUpdatedEvent(
            channel_id=uuid4(),
            message=active.model_copy(
                update={"edited_at": datetime(2026, 9, 10, tzinfo=UTC), "revision": 1}
            ),
        )


def test_history_openapi_exposes_nullable_mutation_fields() -> None:
    schema = app.openapi()["components"]["schemas"]["HistoryMessageResult"]

    assert "edited_at" in schema["properties"]
    assert "deleted_at" in schema["properties"]
    assert {choice["type"] for choice in schema["properties"]["content"]["anyOf"]} == {
        "string",
        "null",
    }


def create_mock_message_service(fake_msg_id: UUID | None = None) -> AsyncMock:
    """Create a mock MessageService returning realistic MessageResult instances."""
    msg_id = fake_msg_id or uuid4()
    mock_service = AsyncMock()

    async def mock_persist(cmd):
        return MessageResult(
            id=msg_id,
            server_id=cmd.server_id,
            channel_id=cmd.channel_id,
            author_id=cmd.author_id,
            client_message_id=cmd.client_message_id,
            sequence=1,
            content=cmd.content,
            created_at="2026-09-15T12:00:00Z",
        )

    mock_service.find_send_retry.return_value = None
    mock_service.edit_target_server.return_value = uuid4()
    mock_service.persist_channel_message.side_effect = mock_persist
    mock_service.resolve_mentions.return_value = ([], [])
    mock_service.get_channel_messages_after.return_value = []
    mock_service.get_channel_recovery_high_water.return_value = 0
    return mock_service


@pytest.fixture(autouse=True)
def override_message_service():
    """Ensure all unit tests use an isolated mock service without requiring live MongoDB."""
    mock_service = create_mock_message_service()
    app.dependency_overrides[get_message_service] = lambda: mock_service
    yield mock_service
    app.dependency_overrides.clear()


def test_websocket_connect_and_receive_connected():
    """Verify standard WebSocket handshake produces connected event."""
    client = TestClient(app)
    with client.websocket_connect("/ws", headers=DEFAULT_AUTH_HEADERS) as ws:
        msg = ws.receive_json()
        assert msg == {"type": "connected"}


def test_websocket_messaging_ack_and_broadcast():
    """Verify sender receives message_ack and subscriber receives message_created."""
    fake_msg_id = uuid4()
    mock_service = create_mock_message_service(fake_msg_id)
    app.dependency_overrides[get_message_service] = lambda: mock_service

    client = TestClient(app)
    server_id = uuid4()
    channel_id = uuid4()

    with (
        client.websocket_connect("/ws", headers=DEFAULT_AUTH_HEADERS) as ws1,
        client.websocket_connect("/ws", headers=DEFAULT_AUTH_HEADERS) as ws2,
    ):
        assert ws1.receive_json() == {"type": "connected"}
        assert ws2.receive_json() == {"type": "connected"}

        # ws2 subscribes to the channel
        ws2.send_json({"type": "subscribe", "channel_id": str(channel_id)})
        assert ws2.receive_json() == {"type": "subscribed", "channel_id": str(channel_id)}

        # ws1 sends a message
        client_msg_id = str(uuid4())
        ws1.send_json(
            {
                "type": "send_message",
                "server_id": str(server_id),
                "channel_id": str(channel_id),
                "client_message_id": client_msg_id,
                "content": "Hello world!",
            }
        )

        # ws1 receives ack
        ack = ws1.receive_json()
        assert ack["type"] == "message_ack"
        assert ack["client_message_id"] == client_msg_id
        assert ack["message"]["content"] == "Hello world!"
        assert ack["message"]["id"] == str(fake_msg_id)

        # ws2 receives broadcast
        event = ws2.receive_json()
        assert event["type"] == "message_created"
        assert event["channel_id"] == str(channel_id)
        assert event["message"]["content"] == "Hello world!"
        assert event["message"]["id"] == str(fake_msg_id)


def test_websocket_channel_isolation():
    """Verify messages on channel A are not broadcast to subscribers of channel B."""
    client = TestClient(app)
    server_id = uuid4()
    channel_a = uuid4()
    channel_b = uuid4()

    with (
        client.websocket_connect("/ws", headers=DEFAULT_AUTH_HEADERS) as ws_sender,
        client.websocket_connect("/ws", headers=DEFAULT_AUTH_HEADERS) as ws_other,
    ):
        assert ws_sender.receive_json() == {"type": "connected"}
        assert ws_other.receive_json() == {"type": "connected"}

        # ws_other subscribes only to channel B
        ws_other.send_json({"type": "subscribe", "channel_id": str(channel_b)})
        assert ws_other.receive_json() == {"type": "subscribed", "channel_id": str(channel_b)}

        # ws_sender sends to channel A
        client_msg_id = str(uuid4())
        ws_sender.send_json(
            {
                "type": "send_message",
                "server_id": str(server_id),
                "channel_id": str(channel_a),
                "client_message_id": client_msg_id,
                "content": "Secret message for channel A",
            }
        )

        # ws_sender gets ack
        ack = ws_sender.receive_json()
        assert ack["type"] == "message_ack"

        # ws_sender subscribes to channel A and sends again
        ws_sender.send_json({"type": "subscribe", "channel_id": str(channel_a)})
        assert ws_sender.receive_json() == {"type": "subscribed", "channel_id": str(channel_a)}
        client_msg_id_2 = str(uuid4())
        ws_sender.send_json(
            {
                "type": "send_message",
                "server_id": str(server_id),
                "channel_id": str(channel_a),
                "client_message_id": client_msg_id_2,
                "content": "Second message for channel A",
            }
        )
        # ws_sender receives ack, then its own broadcast
        ack2 = ws_sender.receive_json()
        assert ack2["type"] == "message_ack"
        broadcast = ws_sender.receive_json()
        assert broadcast["type"] == "message_created"
        assert broadcast["channel_id"] == str(channel_a)


def test_websocket_validation_error_null_bytes_and_whitespace():
    """Verify rejection of null bytes and whitespace-only message content."""
    client = TestClient(app)
    server_id = uuid4()
    channel_id = uuid4()

    with client.websocket_connect("/ws", headers=DEFAULT_AUTH_HEADERS) as ws:
        assert ws.receive_json() == {"type": "connected"}

        # Null bytes rejection
        ws.send_json(
            {
                "type": "send_message",
                "server_id": str(server_id),
                "channel_id": str(channel_id),
                "client_message_id": str(uuid4()),
                "content": "Hello\x00World",
            }
        )
        err1 = ws.receive_json()
        assert err1["type"] == "error"
        assert err1["code"] == "invalid_format"
        assert "null bytes" in err1["message"]

        # Whitespace-only rejection
        ws.send_json(
            {
                "type": "send_message",
                "server_id": str(server_id),
                "channel_id": str(channel_id),
                "client_message_id": str(uuid4()),
                "content": "     ",
            }
        )
        err2 = ws.receive_json()
        assert err2["type"] == "error"
        assert err2["code"] == "invalid_format"
        assert "whitespace" in err2["message"]


def test_websocket_invalid_json_and_payload_types():
    """Verify graceful error reporting when client sends non-JSON or non-object payloads."""
    client = TestClient(app)

    with client.websocket_connect("/ws", headers=DEFAULT_AUTH_HEADERS) as ws:
        assert ws.receive_json() == {"type": "connected"}

        # Non-JSON plain text
        ws.send_text("this is not json")
        err1 = ws.receive_json()
        assert err1["type"] == "error"
        assert err1["code"] == "invalid_json"

        # Non-object JSON array
        ws.send_json([1, 2, 3])
        err2 = ws.receive_json()
        assert err2["type"] == "error"
        assert err2["code"] == "invalid_payload"

        # Unknown command type
        ws.send_json({"type": "some_random_action"})
        err3 = ws.receive_json()
        assert err3["type"] == "error"
        assert err3["code"] == "unknown_command"


def test_websocket_access_forbidden():
    """Verify denial when ChannelAccessVerifier rejects user admission."""

    class DenyingAccessVerifier(ChannelAccessVerifier):
        async def can_view_channel(
            self, user_id: UUID, channel_id: UUID, server_id: UUID | None = None
        ) -> bool:
            return False

        async def can_send_message(
            self, user_id: UUID, channel_id: UUID, server_id: UUID | None = None
        ) -> bool:
            return False

    app.dependency_overrides[get_channel_access_verifier] = lambda: DenyingAccessVerifier()
    client = TestClient(app)
    channel_id = uuid4()

    try:
        with client.websocket_connect("/ws", headers=DEFAULT_AUTH_HEADERS) as ws:
            assert ws.receive_json() == {"type": "connected"}

            # Subscribe denied
            ws.send_json({"type": "subscribe", "channel_id": str(channel_id)})
            err1 = ws.receive_json()
            assert err1["type"] == "error"
            assert err1["code"] == "forbidden"

            # Send denied
            ws.send_json(
                {
                    "type": "send_message",
                    "server_id": str(uuid4()),
                    "channel_id": str(channel_id),
                    "client_message_id": str(uuid4()),
                    "content": "Hello",
                }
            )
            err2 = ws.receive_json()
            assert err2["type"] == "error"
            assert err2["code"] == "forbidden"
    finally:
        app.dependency_overrides.pop(get_channel_access_verifier, None)


def test_websocket_subscribe_records_owning_server():
    """Subscribe admission records the owning server for server-scoped enforcement."""
    server_id = uuid4()
    channel_id = uuid4()

    class ScopedAccessVerifier(ChannelAccessVerifier):
        async def can_view_channel(
            self, user_id: UUID, channel_id: UUID, server_id: UUID | None = None
        ) -> bool:
            return True

        async def can_send_message(
            self, user_id: UUID, channel_id: UUID, server_id: UUID | None = None
        ) -> bool:
            return True

        async def resolve_view_admission(self, user_id: UUID, channel_id: UUID):
            return ChannelAccessAdmission(server_id=server_id, access_version=3)

    app.dependency_overrides[get_channel_access_verifier] = lambda: ScopedAccessVerifier()
    manager = app.state.connection_manager
    client = TestClient(app)

    try:
        with client.websocket_connect("/ws", headers=DEFAULT_AUTH_HEADERS) as ws:
            assert ws.receive_json() == {"type": "connected"}
            ws.send_json({"type": "subscribe", "channel_id": str(channel_id)})
            assert ws.receive_json() == {"type": "subscribed", "channel_id": str(channel_id)}
            assert manager._channel_servers[channel_id] == server_id
    finally:
        app.dependency_overrides.pop(get_channel_access_verifier, None)


def test_websocket_subscribe_with_after_recovers_missed_messages():
    """Verify subscribing with after cursor returns missed messages before live ones."""
    server_id = uuid4()
    channel_id = uuid4()
    author_id = uuid4()

    msg2 = MessageResult(
        id=uuid4(),
        server_id=server_id,
        channel_id=channel_id,
        author_id=author_id,
        client_message_id=uuid4(),
        sequence=2,
        content="Missed message 2",
        created_at="2026-09-15T12:01:00Z",
    )
    msg3 = MessageResult(
        id=uuid4(),
        server_id=server_id,
        channel_id=channel_id,
        author_id=author_id,
        client_message_id=uuid4(),
        sequence=3,
        content="Missed message 3",
        created_at="2026-09-15T12:02:00Z",
    )

    mock_service = create_mock_message_service()
    mock_service.get_channel_messages_after.return_value = [msg2, msg3]
    mock_service.get_channel_recovery_high_water.return_value = 3
    app.dependency_overrides[get_message_service] = lambda: mock_service

    client = TestClient(app)
    with client.websocket_connect("/ws", headers=DEFAULT_AUTH_HEADERS) as ws:
        assert ws.receive_json() == {"type": "connected"}

        # Subscribe with after=1
        ws.send_json({"type": "subscribe", "channel_id": str(channel_id), "after": 1})

        # Client receives missed message 2
        evt1 = ws.receive_json()
        assert evt1["type"] == "message_created"
        assert evt1["message"]["sequence"] == 2
        assert evt1["message"]["content"] == "Missed message 2"

        # Client receives missed message 3
        evt2 = ws.receive_json()
        assert evt2["type"] == "message_created"
        assert evt2["message"]["sequence"] == 3
        assert evt2["message"]["content"] == "Missed message 3"
        assert ws.receive_json() == {"type": "subscribed", "channel_id": str(channel_id)}

        mock_service.get_channel_messages_after.assert_awaited_once_with(
            channel_id,
            after=1,
            through=3,
        )


def test_websocket_replays_tombstone_without_a_creation_gap():
    """A deleted position advances recovery without exposing its former content."""
    channel_id = uuid4()
    tombstone = MessageResult(
        id=uuid4(),
        server_id=uuid4(),
        channel_id=channel_id,
        author_id=uuid4(),
        client_message_id=uuid4(),
        sequence=2,
        revision=1,
        content=None,
        created_at="2026-09-15T12:01:00Z",
        deleted_at="2026-09-15T12:02:00Z",
    )
    mock_service = create_mock_message_service()
    mock_service.get_channel_messages_after.return_value = [tombstone]
    mock_service.get_channel_recovery_high_water.return_value = 2
    app.dependency_overrides[get_message_service] = lambda: mock_service

    client = TestClient(app)
    with client.websocket_connect("/ws", headers=DEFAULT_AUTH_HEADERS) as ws:
        assert ws.receive_json() == {"type": "connected"}
        ws.send_json({"type": "subscribe", "channel_id": str(channel_id), "after": 1})
        replay = ws.receive_json()
        assert replay["type"] == "message_deleted"
        assert replay["message"]["sequence"] == 2
        assert replay["message"]["content"] is None
        assert ws.receive_json() == {"type": "subscribed", "channel_id": str(channel_id)}


def test_websocket_subscribe_with_after_fenced_channel():
    """Verify subscribe with after on a fenced/deleted channel returns not_found error."""
    channel_id = uuid4()
    mock_service = create_mock_message_service()
    mock_service.get_channel_recovery_high_water.side_effect = ChannelStreamFencedError("fenced")
    app.dependency_overrides[get_message_service] = lambda: mock_service

    client = TestClient(app)
    with client.websocket_connect("/ws", headers=DEFAULT_AUTH_HEADERS) as ws:
        assert ws.receive_json() == {"type": "connected"}

        ws.send_json({"type": "subscribe", "channel_id": str(channel_id), "after": 1})
        err = ws.receive_json()
        assert err["type"] == "error"
        assert err["code"] == "not_found"
        assert "Channel not found or deleted" in err["message"]


def test_websocket_subscribe_with_after_invalid_cursor():
    """Verify subscribe with after < 1 returns invalid_format error."""
    channel_id = uuid4()
    client = TestClient(app)
    with client.websocket_connect("/ws", headers=DEFAULT_AUTH_HEADERS) as ws:
        assert ws.receive_json() == {"type": "connected"}

        ws.send_json({"type": "subscribe", "channel_id": str(channel_id), "after": 0})
        err = ws.receive_json()
        assert err["type"] == "error"
        assert err["code"] == "invalid_format"


def test_websocket_rejects_cursor_ahead_of_durable_history():
    """Prevent a client cursor from suppressing future legitimate live messages."""
    channel_id = uuid4()
    mock_service = create_mock_message_service()
    mock_service.get_channel_recovery_high_water.return_value = 3
    app.dependency_overrides[get_message_service] = lambda: mock_service

    client = TestClient(app)
    with client.websocket_connect("/ws", headers=DEFAULT_AUTH_HEADERS) as ws:
        assert ws.receive_json() == {"type": "connected"}
        ws.send_json({"type": "subscribe", "channel_id": str(channel_id), "after": 4})
        assert ws.receive_json() == {
            "type": "error",
            "code": "invalid_cursor",
            "message": "Recovery cursor is ahead of durable channel history",
        }


def test_websocket_rejects_duplicate_channel_subscription():
    """Keep one recovery state machine per socket and channel."""
    channel_id = uuid4()
    client = TestClient(app)
    with client.websocket_connect("/ws", headers=DEFAULT_AUTH_HEADERS) as ws:
        assert ws.receive_json() == {"type": "connected"}
        ws.send_json({"type": "subscribe", "channel_id": str(channel_id)})
        assert ws.receive_json() == {"type": "subscribed", "channel_id": str(channel_id)}
        ws.send_json({"type": "subscribe", "channel_id": str(channel_id)})
        assert ws.receive_json() == {
            "type": "error",
            "code": "already_subscribed",
            "message": "Already subscribed to channel",
        }


def test_websocket_repeated_reconnects_with_after():
    """Verify repeated client reconnects cleanly resume from updated after sequence."""
    channel_id = uuid4()
    server_id = uuid4()
    author_id = uuid4()

    mock_service = create_mock_message_service()

    def get_messages_mock(cid, *, after, through):
        return [
            MessageResult(
                id=uuid4(),
                server_id=server_id,
                channel_id=channel_id,
                author_id=author_id,
                client_message_id=uuid4(),
                sequence=s,
                content=f"Message {s}",
                created_at="2026-09-15T12:00:00Z",
            )
            for s in range(after + 1, min(after + 3, through + 1))
        ]

    mock_service.get_channel_recovery_high_water.side_effect = [12, 14]
    mock_service.get_channel_messages_after.side_effect = get_messages_mock
    app.dependency_overrides[get_message_service] = lambda: mock_service

    client = TestClient(app)

    # First connection: client reconnects after sequence 10
    with client.websocket_connect("/ws", headers=DEFAULT_AUTH_HEADERS) as ws1:
        assert ws1.receive_json() == {"type": "connected"}
        ws1.send_json({"type": "subscribe", "channel_id": str(channel_id), "after": 10})
        e1 = ws1.receive_json()
        assert e1["message"]["sequence"] == 11
        e2 = ws1.receive_json()
        assert e2["message"]["sequence"] == 12
        assert ws1.receive_json() == {"type": "subscribed", "channel_id": str(channel_id)}

    # Second connection: client reconnects after sequence 12
    with client.websocket_connect("/ws", headers=DEFAULT_AUTH_HEADERS) as ws2:
        assert ws2.receive_json() == {"type": "connected"}
        ws2.send_json({"type": "subscribe", "channel_id": str(channel_id), "after": 12})
        e3 = ws2.receive_json()
        assert e3["message"]["sequence"] == 13
        e4 = ws2.receive_json()
        assert e4["message"]["sequence"] == 14
        assert ws2.receive_json() == {"type": "subscribed", "channel_id": str(channel_id)}


def test_websocket_missing_auth_header_rejected():
    """Verify connecting without X-Discordia-User-Id is closed with code 1008."""
    from starlette.websockets import WebSocketDisconnect

    client = TestClient(app)
    with pytest.raises(WebSocketDisconnect) as exc_info, client.websocket_connect("/ws"):
        pass
    assert exc_info.value.code == 1008


def test_websocket_invalid_auth_header_rejected():
    """Verify connecting with invalid UUID in X-Discordia-User-Id is closed with code 1008."""
    from starlette.websockets import WebSocketDisconnect

    client = TestClient(app)
    with (
        pytest.raises(WebSocketDisconnect) as exc_info,
        client.websocket_connect(
            "/ws",
            headers={
                "X-Discordia-User-Id": "invalid-uuid",
                "X-Discordia-Session-Id": str(uuid4()),
            },
        ),
    ):
        pass
    assert exc_info.value.code == 1008


def test_websocket_missing_session_header_rejected():
    """Reject sockets that cannot be tied to the exact authenticated session."""
    from starlette.websockets import WebSocketDisconnect

    client = TestClient(app)
    headers = {"X-Discordia-User-Id": str(uuid4())}
    with (
        pytest.raises(WebSocketDisconnect) as exc_info,
        client.websocket_connect("/ws", headers=headers),
    ):
        pass
    assert exc_info.value.code == 1008


def test_websocket_send_message_forbidden_when_write_denied():
    """Verify send_message is rejected with forbidden error when can_send_message returns False."""

    class ReadOnlyAccessVerifier(ChannelAccessVerifier):
        async def can_view_channel(
            self, user_id: UUID, channel_id: UUID, server_id: UUID | None = None
        ) -> bool:
            return True

        async def can_send_message(
            self, user_id: UUID, channel_id: UUID, server_id: UUID | None = None
        ) -> bool:
            return False

    app.dependency_overrides[get_channel_access_verifier] = lambda: ReadOnlyAccessVerifier()
    client = TestClient(app)
    channel_id = uuid4()
    server_id = uuid4()

    try:
        with client.websocket_connect("/ws", headers=DEFAULT_AUTH_HEADERS) as ws:
            assert ws.receive_json() == {"type": "connected"}

            # Subscribe is allowed
            ws.send_json({"type": "subscribe", "channel_id": str(channel_id)})
            assert ws.receive_json() == {"type": "subscribed", "channel_id": str(channel_id)}

            # Send message is denied
            ws.send_json(
                {
                    "type": "send_message",
                    "server_id": str(server_id),
                    "channel_id": str(channel_id),
                    "client_message_id": str(uuid4()),
                    "content": "Hello",
                }
            )
            err = ws.receive_json()
            assert err["type"] == "error"
            assert err["code"] == "forbidden"
            assert err["message"] == "Access denied to channel"
    finally:
        app.dependency_overrides.pop(get_channel_access_verifier, None)


def test_websocket_rechecks_text_mute_without_closing_or_caching_the_socket(
    override_message_service,
) -> None:
    """Each command uses current Servers authority, so unmute needs no socket reset."""

    class MutableAccessVerifier(ChannelAccessVerifier):
        can_send = True

        async def can_view_channel(
            self, user_id: UUID, channel_id: UUID, server_id: UUID | None = None
        ) -> bool:
            return True

        async def can_send_message(
            self, user_id: UUID, channel_id: UUID, server_id: UUID | None = None
        ) -> bool:
            return self.can_send

    verifier = MutableAccessVerifier()
    app.dependency_overrides[get_channel_access_verifier] = lambda: verifier
    adapter = MemoryFanoutAdapter()
    adapter.publish = AsyncMock(wraps=adapter.publish)
    manager = ConnectionManager(adapter)
    app.dependency_overrides[get_connection_manager] = lambda: manager
    channel_id, server_id = uuid4(), uuid4()

    def send(ws, content):
        ws.send_json(
            {
                "type": "send_message",
                "server_id": str(server_id),
                "channel_id": str(channel_id),
                "client_message_id": str(uuid4()),
                "content": content,
            }
        )
        return ws.receive_json()

    with TestClient(app).websocket_connect("/ws", headers=DEFAULT_AUTH_HEADERS) as ws:
        assert ws.receive_json() == {"type": "connected"}
        assert send(ws, "Before mute")["type"] == "message_ack"
        assert override_message_service.persist_channel_message.await_count == 1
        assert adapter.publish.await_count == 1

        verifier.can_send = False
        denied = send(ws, "During mute")
        assert denied["type"] == "error" and denied["code"] == "forbidden"
        assert override_message_service.persist_channel_message.await_count == 1
        assert adapter.publish.await_count == 1

        verifier.can_send = True
        restored = send(ws, "After unmute or expiry")
        assert restored["type"] == "message_ack"
        assert override_message_service.persist_channel_message.await_count == 2
        assert adapter.publish.await_count == 2


@pytest.mark.asyncio
async def test_send_message_cannot_cross_suspension_fence():
    """Do not persist after suspension wins a race with the Servers permission call."""
    manager = ConnectionManager(MemoryFanoutAdapter())
    websocket = AsyncMock()
    access_verifier = AsyncMock(spec=ChannelAccessVerifier)
    message_service = create_mock_message_service()
    current_user_id = uuid4()
    server_id = uuid4()
    channel_id = uuid4()

    async def suspend_while_authorizing(*args, **kwargs):
        await manager.handle_server_access_changed(
            server_id,
            suspended=True,
            access_version=2,
        )
        return ChannelAccessAdmission(server_id=server_id, access_version=1)

    access_verifier.resolve_send_admission.side_effect = suspend_while_authorizing
    await _handle_send_message(
        websocket,
        current_user_id,
        {
            "type": "send_message",
            "server_id": str(server_id),
            "channel_id": str(channel_id),
            "client_message_id": str(uuid4()),
            "content": "must not be persisted",
        },
        access_verifier,
        message_service,
        manager,
    )

    message_service.persist_channel_message.assert_not_awaited()
    websocket.send_json.assert_awaited_once_with(
        {
            "type": "error",
            "code": "server_suspended",
            "message": "Server suspended",
            "channel_id": str(channel_id),
            "server_id": str(server_id),
        }
    )


def test_websocket_reports_live_delivery_failure_after_persistence() -> None:
    """Keep the persistence acknowledgement when transient fan-out is unavailable."""

    class FailingFanoutAdapter(MemoryFanoutAdapter):
        async def publish(self, channel_id: UUID, message_json: str) -> None:
            raise FanoutPublishError("broker unavailable")

    manager = ConnectionManager(FailingFanoutAdapter())
    app.dependency_overrides[get_connection_manager] = lambda: manager
    client = TestClient(app)

    try:
        with client.websocket_connect("/ws", headers=DEFAULT_AUTH_HEADERS) as ws:
            assert ws.receive_json() == {"type": "connected"}
            client_message_id = str(uuid4())
            ws.send_json(
                {
                    "type": "send_message",
                    "server_id": str(uuid4()),
                    "channel_id": str(uuid4()),
                    "client_message_id": client_message_id,
                    "content": "Persist this even if live delivery is down",
                }
            )

            acknowledgement = ws.receive_json()
            assert acknowledgement["type"] == "message_ack"
            assert acknowledgement["client_message_id"] == client_message_id
            assert ws.receive_json() == {
                "type": "error",
                "code": "delivery_unavailable",
                "message": "Message was saved but live delivery is temporarily unavailable",
            }
    finally:
        app.dependency_overrides.pop(get_connection_manager, None)


@pytest.mark.parametrize("command_type", ["send_message", "edit_message"])
@pytest.mark.parametrize("publish_fails", [False, True])
@pytest.mark.parametrize(
    "disconnect_error",
    [WebSocketDisconnect(code=1006), RuntimeError("Cannot call send once closed")],
)
async def test_disconnected_sender_does_not_block_live_publication(
    command_type: str, publish_fails: bool, disconnect_error: Exception
) -> None:
    """A lost acknowledgement must not hide a committed message from subscribers."""
    channel_id, server_id, author_id, message_id, client_message_id = (uuid4() for _ in range(5))
    message = MessageResult(
        id=message_id,
        server_id=server_id,
        channel_id=channel_id,
        author_id=author_id,
        client_message_id=client_message_id,
        sequence=1,
        content="Updated text",
        created_at=datetime.now(UTC),
        edited_at=datetime.now(UTC) if command_type == "edit_message" else None,
        revision=1 if command_type == "edit_message" else 0,
    )
    websocket = _WebSocketStub(AsyncMock(side_effect=disconnect_error))
    verifier = SimpleNamespace(
        can_send_message=AsyncMock(return_value=True),
        can_view_channel=AsyncMock(return_value=True),
        resolve_send_admission=AsyncMock(
            return_value=ChannelAccessAdmission(
                server_id=server_id,
                access_version=None,
            )
        ),
    )
    service = SimpleNamespace(
        find_send_retry=AsyncMock(return_value=None),
        edit_target_server=AsyncMock(return_value=server_id),
        check_message_filter=AsyncMock(),
        resolve_mentions=AsyncMock(return_value=([], [])),
        persist_channel_message=AsyncMock(return_value=message),
        edit_message=AsyncMock(return_value=message),
    )
    adapter = SimpleNamespace(
        publish=AsyncMock(
            side_effect=FanoutPublishError("broker unavailable") if publish_fails else None
        )
    )
    manager = ConnectionManager(adapter)
    command = {
        "type": command_type,
        "channel_id": str(channel_id),
        "content": "Updated text",
    }
    if command_type == "send_message":
        command.update(server_id=str(server_id), client_message_id=str(client_message_id))
        handler = _handle_send_message
    else:
        command["message_id"] = str(message_id)
        handler = _handle_edit_message

    with pytest.raises(WebSocketDisconnect):
        await handler(websocket, author_id, command, verifier, service, manager)

    adapter.publish.assert_awaited_once()
    published_channel, published_json = adapter.publish.await_args.args
    assert published_channel == channel_id
    assert json.loads(published_json)["type"] == (
        "message_created" if command_type == "send_message" else "message_updated"
    )
    websocket.send_json.assert_awaited_once()


def test_websocket_edit_ack_and_fanout_with_read_only_channel(override_message_service) -> None:
    """An author with view access receives a durable ack and subscribers see the edit."""

    class ReadOnlyAccessVerifier(ChannelAccessVerifier):
        async def can_view_channel(
            self, user_id: UUID, channel_id: UUID, server_id: UUID | None = None
        ) -> bool:
            return True

        async def can_send_message(
            self, user_id: UUID, channel_id: UUID, server_id: UUID | None = None
        ) -> bool:
            return False

    channel_id = uuid4()
    message_id = uuid4()
    app.dependency_overrides[get_channel_access_verifier] = lambda: ReadOnlyAccessVerifier()

    async def edit(command):
        assert command.author_id == UUID(DEFAULT_AUTH_HEADERS["X-Discordia-User-Id"])
        assert command.message_id == message_id
        return MessageResult(
            id=message_id,
            server_id=uuid4(),
            channel_id=channel_id,
            author_id=command.author_id,
            client_message_id=uuid4(),
            sequence=7,
            content=command.content,
            created_at="2026-09-15T12:00:00Z",
            edited_at="2026-09-15T12:01:00Z",
            revision=1,
        )

    override_message_service.edit_message.side_effect = edit
    client = TestClient(app)
    with (
        client.websocket_connect("/ws", headers=DEFAULT_AUTH_HEADERS) as author,
        client.websocket_connect("/ws", headers=DEFAULT_AUTH_HEADERS) as subscriber,
    ):
        assert author.receive_json()["type"] == "connected"
        assert subscriber.receive_json()["type"] == "connected"
        subscriber.send_json({"type": "subscribe", "channel_id": str(channel_id)})
        assert subscriber.receive_json()["type"] == "subscribed"

        author.send_json(
            {
                "type": "edit_message",
                "channel_id": str(channel_id),
                "message_id": str(message_id),
                "content": "Corrected",
            }
        )
        ack = author.receive_json()
        event = subscriber.receive_json()
        assert ack["type"] == "message_edit_ack"
        assert event["type"] == "message_updated"
        assert ack["message"] == event["message"]
        assert event["message"]["content"] == "Corrected"
        assert event["message"]["sequence"] == 7
        assert event["message"]["revision"] == 1


def test_websocket_delete_ack_and_fanout(override_message_service) -> None:
    """A delete command acknowledges its requester and reaches another live socket."""
    channel_id, message_id = uuid4(), uuid4()
    requester_id = UUID(DEFAULT_AUTH_HEADERS["X-Discordia-User-Id"])

    async def delete(command, access_verifier):
        assert command.requester_id == requester_id
        assert command.channel_id == channel_id
        assert command.message_id == message_id
        return MessageResult(
            id=message_id,
            server_id=uuid4(),
            channel_id=channel_id,
            author_id=requester_id,
            client_message_id=uuid4(),
            sequence=7,
            content=None,
            created_at="2026-09-15T12:00:00Z",
            deleted_at="2026-09-15T12:01:00Z",
            revision=1,
        )

    override_message_service.delete_message.side_effect = delete
    client = TestClient(app)
    with (
        client.websocket_connect("/ws", headers=DEFAULT_AUTH_HEADERS) as requester,
        client.websocket_connect("/ws", headers=DEFAULT_AUTH_HEADERS) as subscriber,
    ):
        assert requester.receive_json()["type"] == "connected"
        assert subscriber.receive_json()["type"] == "connected"
        requester.send_json({"type": "subscribe", "channel_id": str(channel_id)})
        assert requester.receive_json()["type"] == "subscribed"
        subscriber.send_json({"type": "subscribe", "channel_id": str(channel_id)})
        assert subscriber.receive_json()["type"] == "subscribed"

        requester.send_json(
            {
                "type": "delete_message",
                "channel_id": str(channel_id),
                "message_id": str(message_id),
            }
        )
        ack = requester.receive_json()
        requester_event = requester.receive_json()
        event = subscriber.receive_json()
        assert ack["type"] == "message_delete_ack"
        assert requester_event["type"] == "message_deleted"
        assert event["type"] == "message_deleted"
        assert event["channel_id"] == str(channel_id)
        assert requester_event == event
        assert ack["message"] == event["message"]
        assert event["message"]["id"] == str(message_id)
        assert event["message"]["content"] is None
        assert event["message"]["deleted_at"] is not None
        assert event["message"]["revision"] == 1

    override_message_service.delete_message.assert_awaited_once()


def test_websocket_edit_rechecks_view_access_after_subscribe(override_message_service) -> None:
    """A prior subscription does not authorize an edit after view access is lost."""

    class RevokedAccessVerifier(ChannelAccessVerifier):
        allowed = True

        async def can_view_channel(
            self, user_id: UUID, channel_id: UUID, server_id: UUID | None = None
        ) -> bool:
            return self.allowed

        async def can_send_message(
            self, user_id: UUID, channel_id: UUID, server_id: UUID | None = None
        ) -> bool:
            return False

    verifier = RevokedAccessVerifier()
    app.dependency_overrides[get_channel_access_verifier] = lambda: verifier
    channel_id = uuid4()
    with TestClient(app).websocket_connect("/ws", headers=DEFAULT_AUTH_HEADERS) as ws:
        assert ws.receive_json()["type"] == "connected"
        ws.send_json({"type": "subscribe", "channel_id": str(channel_id)})
        assert ws.receive_json()["type"] == "subscribed"
        verifier.allowed = False
        ws.send_json(
            {
                "type": "edit_message",
                "channel_id": str(channel_id),
                "message_id": str(uuid4()),
                "content": "Denied",
            }
        )
        assert ws.receive_json()["code"] == "forbidden"
    override_message_service.edit_message.assert_not_awaited()


@pytest.mark.parametrize("content", ["   ", "bad\x00text", "x" * 2001])
def test_websocket_edit_rejects_invalid_content(content, override_message_service) -> None:
    """Edits use the same text limits as new messages before any database call."""
    with TestClient(app).websocket_connect("/ws", headers=DEFAULT_AUTH_HEADERS) as ws:
        assert ws.receive_json()["type"] == "connected"
        ws.send_json(
            {
                "type": "edit_message",
                "channel_id": str(uuid4()),
                "message_id": str(uuid4()),
                "content": content,
            }
        )
        assert ws.receive_json()["code"] == "invalid_format"
    override_message_service.edit_message.assert_not_awaited()


def test_websocket_edit_hides_missing_or_foreign_message(override_message_service) -> None:
    """The edit boundary gives no clue whether another user's message exists."""
    override_message_service.edit_message.side_effect = MessageNotFoundError("Message not found")
    with TestClient(app).websocket_connect("/ws", headers=DEFAULT_AUTH_HEADERS) as ws:
        assert ws.receive_json()["type"] == "connected"
        ws.send_json(
            {
                "type": "edit_message",
                "channel_id": str(uuid4()),
                "message_id": str(uuid4()),
                "content": "Denied",
            }
        )
        assert ws.receive_json() == {
            "type": "error",
            "code": "not_found",
            "message": "Message not found",
        }


def test_websocket_edit_reports_exhausted_write_conflicts(override_message_service) -> None:
    """A failed edit never receives a persistence acknowledgement."""
    override_message_service.edit_message.side_effect = MessageEditUnavailableError(
        "concurrent writes"
    )
    with TestClient(app).websocket_connect("/ws", headers=DEFAULT_AUTH_HEADERS) as ws:
        assert ws.receive_json()["type"] == "connected"
        ws.send_json(
            {
                "type": "edit_message",
                "channel_id": str(uuid4()),
                "message_id": str(uuid4()),
                "content": "Retry later",
            }
        )
        assert ws.receive_json() == {
            "type": "error",
            "code": "edit_unavailable",
            "message": "Message edit temporarily unavailable",
        }


def test_websocket_edit_rejects_client_supplied_user_id(override_message_service) -> None:
    """The author is bound to the trusted handshake, never selected by the command."""
    with TestClient(app).websocket_connect("/ws", headers=DEFAULT_AUTH_HEADERS) as ws:
        assert ws.receive_json()["type"] == "connected"
        ws.send_json(
            {
                "type": "edit_message",
                "channel_id": str(uuid4()),
                "message_id": str(uuid4()),
                "user_id": str(uuid4()),
                "content": "Spoofed",
            }
        )
        assert ws.receive_json()["code"] == "invalid_format"
    override_message_service.edit_message.assert_not_awaited()


def test_websocket_edit_reports_delivery_failure_after_ack(override_message_service) -> None:
    """A broker outage cannot retract an edit that MongoDB already committed."""

    class FailingFanoutAdapter(MemoryFanoutAdapter):
        async def publish(self, channel_id: UUID, message_json: str) -> None:
            raise FanoutPublishError("broker unavailable")

    channel_id, message_id = uuid4(), uuid4()
    mock_result = MessageResult(
        id=message_id,
        server_id=uuid4(),
        channel_id=channel_id,
        author_id=UUID(DEFAULT_AUTH_HEADERS["X-Discordia-User-Id"]),
        client_message_id=uuid4(),
        sequence=3,
        content="Durable edit",
        created_at="2026-09-15T12:00:00Z",
        edited_at="2026-09-15T12:01:00Z",
        revision=1,
    )
    override_message_service.edit_message.return_value = mock_result
    app.dependency_overrides[get_connection_manager] = lambda: ConnectionManager(
        FailingFanoutAdapter()
    )

    with TestClient(app).websocket_connect("/ws", headers=DEFAULT_AUTH_HEADERS) as ws:
        assert ws.receive_json()["type"] == "connected"
        ws.send_json(
            {
                "type": "edit_message",
                "channel_id": str(channel_id),
                "message_id": str(message_id),
                "content": "Durable edit",
            }
        )
        assert ws.receive_json()["type"] == "message_edit_ack"
        assert ws.receive_json()["code"] == "delivery_unavailable"


@pytest.mark.parametrize("command_type", [[], {}])
def test_non_string_command_type_preserves_socket_and_subscription(command_type):
    """Malformed type receives a protocol error and the same subscription still delivers."""
    channel, server = uuid4(), uuid4()
    with TestClient(app).websocket_connect("/ws", headers=DEFAULT_AUTH_HEADERS) as socket:
        assert socket.receive_json()["type"] == "connected"
        socket.send_json({"type": "subscribe", "channel_id": str(channel)})
        assert socket.receive_json()["type"] == "subscribed"
        socket.send_json({"type": command_type})
        error = socket.receive_json()
        assert error["type"] == "error" and error["code"] == "unknown_command"
        socket.send_json(
            {
                "type": "send_message",
                "channel_id": str(channel),
                "server_id": str(server),
                "client_message_id": str(uuid4()),
                "content": "Still subscribed",
            }
        )
        assert socket.receive_json()["type"] == "message_ack"
        assert socket.receive_json()["type"] == "message_created"


def test_filter_rejection_keeps_websocket_open(override_message_service) -> None:
    """A correlated rejection does not prevent a later accepted command."""
    from app.modules.messages.forbidden_words import ForbiddenWordError

    override_message_service.check_message_filter.side_effect = [ForbiddenWordError(), None]
    server_id, channel_id, first, second = (uuid4() for _ in range(4))
    with TestClient(app).websocket_connect("/ws", headers=DEFAULT_AUTH_HEADERS) as socket:
        assert socket.receive_json()["type"] == "connected"
        command = {
            "type": "send_message",
            "server_id": str(server_id),
            "channel_id": str(channel_id),
            "client_message_id": str(first),
            "content": "blocked",
        }
        socket.send_json(command)
        error = socket.receive_json()
        assert error["code"] == "forbidden_word"
        assert error["channel_id"] == str(channel_id)
        assert error["client_message_id"] == str(first)
        socket.send_json({**command, "client_message_id": str(second), "content": "allowed"})
        assert socket.receive_json()["type"] == "message_ack"
    assert override_message_service.persist_channel_message.await_count == 1
