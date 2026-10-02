from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.factory import create_app


def test_websocket_connection_handshake(settings: Settings) -> None:
    with (
        TestClient(create_app(settings)) as client,
        client.websocket_connect(
            "/ws",
            headers={
                "X-Discordia-User-Id": "00000000-0000-0000-0000-000000000001",
                "X-Discordia-Session-Id": "00000000-0000-0000-0000-000000000002",
            },
        ) as websocket,
    ):
        assert websocket.receive_json() == {"type": "connected"}


def test_authenticated_ws_routes_notification_controls_and_preserves_chat_errors(
    settings: Settings,
):
    """T4 / AC1, AC5: notification commands use the existing authenticated /ws."""
    import json
    from unittest.mock import AsyncMock
    from uuid import uuid4

    from app.modules.messages.deps import get_message_service
    from tests.unread_support import SERVER, command

    app = create_app(settings)
    app.dependency_overrides[get_message_service] = lambda: AsyncMock()
    request = command()
    subscription = uuid4()

    async def handle_control(socket, raw) -> bool:
        assert isinstance(raw, bytes) and json.loads(raw) == request
        await socket.send_json(
            {
                "type": "notification.ready.v1",
                "request_id": request["request_id"],
                "subscription_id": str(subscription),
                "generation": request["generation"],
                "server_ids": [str(SERVER)],
            }
        )
        return True

    feed = AsyncMock()
    feed.handle_control.side_effect = handle_control
    app.state.notification_feed = feed
    app.state.connection_manager.notification_feed = feed
    client = TestClient(app)
    try:
        with client.websocket_connect(
            "/ws",
            headers={
                "X-Discordia-User-Id": str(uuid4()),
                "X-Discordia-Session-Id": str(uuid4()),
            },
        ) as socket:
            assert socket.receive_json() == {"type": "connected"}
            socket.send_json(request)
            assert socket.receive_json()["type"] == "notification.ready.v1"
            socket.send_json({"type": "send_message"})
            error = socket.receive_json()
            assert error["type"] == "error" and error["code"] == "invalid_format"
    finally:
        client.close()
    feed.handle_control.assert_awaited_once()
