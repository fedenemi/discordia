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
