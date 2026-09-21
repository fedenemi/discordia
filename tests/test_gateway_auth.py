from types import SimpleNamespace

import pytest
from starlette.applications import Starlette
from starlette.responses import JSONResponse
from starlette.routing import Route, WebSocketRoute
from starlette.testclient import TestClient
from starlette.websockets import WebSocket, WebSocketDisconnect

from app.core.config import GatewayIngressSettings
from app.core.gateway_auth import GatewayServiceAuthMiddleware


async def _ok(_request: object) -> JSONResponse:
    return JSONResponse({"ok": True})


async def _websocket(websocket: WebSocket) -> None:
    await websocket.accept()
    await websocket.close()


def _client() -> TestClient:
    application = Starlette(
        routes=[
            Route("/api/v1/messages", _ok),
            Route("/livez", _ok),
            WebSocketRoute("/ws", _websocket),
        ]
    )
    application.state.settings = SimpleNamespace(
        gateway=GatewayIngressSettings(service_credential="gateway-test-credential")
    )
    application.add_middleware(
        GatewayServiceAuthMiddleware,
        settings=application.state.settings.gateway,
        protected_prefixes=("/api/v1/", "/ws"),
    )
    return TestClient(application)


def test_protected_http_requires_gateway_credential() -> None:
    with _client() as client:
        rejected = client.get("/api/v1/messages")
        accepted = client.get(
            "/api/v1/messages",
            headers={"X-Discordia-Gateway-Authorization": "gateway-test-credential"},
        )

    assert rejected.status_code == 401
    assert rejected.json()["code"] == "invalid_gateway"
    assert accepted.status_code == 200


def test_websocket_requires_gateway_credential() -> None:
    with (
        _client() as client,
        pytest.raises(WebSocketDisconnect) as caught,
        client.websocket_connect("/ws"),
    ):
        pass

    assert caught.value.code == 1008


def test_health_route_stays_public() -> None:
    with _client() as client:
        response = client.get("/livez")

    assert response.status_code == 200
