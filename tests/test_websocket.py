from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.factory import create_app


def test_websocket_connection_handshake(settings: Settings) -> None:
    with (
        TestClient(create_app(settings)) as client,
        client.websocket_connect("/ws") as websocket,
    ):
        assert websocket.receive_json() == {"type": "connected"}
