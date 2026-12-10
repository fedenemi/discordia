from types import SimpleNamespace

from starlette.applications import Starlette
from starlette.responses import JSONResponse
from starlette.routing import Route
from starlette.testclient import TestClient

from app.core.config import GatewayIngressSettings
from app.core.gateway_auth import GatewayServiceAuthMiddleware


async def _ok(_request: object) -> JSONResponse:
    return JSONResponse({"ok": True})


def _client() -> TestClient:
    application = Starlette(routes=[Route("/api/v1/servers", _ok), Route("/livez", _ok)])
    application.state.settings = SimpleNamespace(
        gateway=GatewayIngressSettings(service_credential="gateway-test-credential")
    )
    application.add_middleware(
        GatewayServiceAuthMiddleware,
        settings=application.state.settings.gateway,
        protected_prefixes=("/api/v1/servers",),
    )
    return TestClient(application)


def test_protected_route_requires_gateway_credential() -> None:
    with _client() as client:
        rejected = client.get("/api/v1/servers")
        accepted = client.get(
            "/api/v1/servers",
            headers={"X-Discordia-Gateway-Authorization": "gateway-test-credential"},
        )

    assert rejected.status_code == 401
    assert rejected.json()["code"] == "invalid_gateway"
    assert accepted.status_code == 200


def test_health_route_stays_public() -> None:
    with _client() as client:
        response = client.get("/livez")

    assert response.status_code == 200
