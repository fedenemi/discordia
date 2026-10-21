from types import SimpleNamespace

from starlette.applications import Starlette
from starlette.responses import JSONResponse
from starlette.routing import Route
from starlette.testclient import TestClient

from app.core.config import GatewayIngressSettings, InternalServiceSettings
from app.core.gateway_auth import GatewayServiceAuthMiddleware, InternalServiceAuthMiddleware


async def _ok(_request: object) -> JSONResponse:
    return JSONResponse({"ok": True})


def _client(credential: str = "gateway-test-credential") -> TestClient:
    application = Starlette(
        routes=[
            Route("/api/v1/example", _ok),
            Route("/livez", _ok),
        ]
    )
    application.state.settings = SimpleNamespace(
        gateway=GatewayIngressSettings(service_credential=credential)
    )
    application.add_middleware(
        GatewayServiceAuthMiddleware,
        settings=application.state.settings.gateway,
        protected_prefixes=("/api/v1/",),
    )
    return TestClient(application)


def test_protected_route_rejects_direct_traffic() -> None:
    with _client() as client:
        response = client.get("/api/v1/example")

    assert response.status_code == 401
    assert response.json()["code"] == "invalid_gateway"
    assert response.headers["cache-control"] == "no-store"


def test_protected_route_accepts_gateway_credential() -> None:
    with _client() as client:
        response = client.get(
            "/api/v1/example",
            headers={"X-Discordia-Gateway-Authorization": "gateway-test-credential"},
        )

    assert response.status_code == 200


def test_protected_route_rejects_ambiguous_gateway_credential() -> None:
    with _client() as client:
        response = client.get(
            "/api/v1/example",
            headers=[
                ("X-Discordia-Gateway-Authorization", "gateway-test-credential"),
                ("X-Discordia-Gateway-Authorization", "gateway-test-credential"),
            ],
        )

    assert response.status_code == 401


def test_health_route_stays_public() -> None:
    with _client() as client:
        response = client.get("/livez")

    assert response.status_code == 200


def test_internal_policy_route_uses_separate_service_credential() -> None:
    application = Starlette(
        routes=[
            Route("/internal/v1/contact-decisions", _ok, methods=["POST"]),
            Route("/api/v1/example", _ok),
        ]
    )
    application.add_middleware(
        InternalServiceAuthMiddleware,
        settings=InternalServiceSettings(credential="communications-test-credential"),
        protected_prefixes=("/internal/v1/contact-decisions",),
    )

    with TestClient(application) as client:
        rejected = client.post("/internal/v1/contact-decisions")
        accepted = client.post(
            "/internal/v1/contact-decisions",
            headers={"X-Service-Authorization": "communications-test-credential"},
        )
        public_route = client.get("/api/v1/example")

    assert rejected.status_code == 401
    assert rejected.json()["code"] == "invalid_service"
    assert rejected.headers["cache-control"] == "no-store"
    assert accepted.status_code == 200
    assert public_route.status_code == 200
