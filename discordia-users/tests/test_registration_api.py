from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.factory import create_app
from app.modules.identity.accounts.registration import (
    EmailAlreadyRegisteredError,
    InvalidDisplayNameError,
    InvalidRegistrationEmailError,
)
from app.modules.identity.accounts.router import get_registration_service
from app.modules.identity.passwords import WeakPasswordError
from app.modules.identity.sessions.login import EstablishedSession


class RegistrationResultService:
    def __init__(self, error: Exception | None = None) -> None:
        self.error = error
        self.commands = []

    async def register(self, command) -> EstablishedSession:
        self.commands.append(command)
        if self.error is not None:
            raise self.error
        now = datetime(2026, 9, 15, 12, 0, tzinfo=UTC)
        return EstablishedSession(
            access_token="signed-access-token",
            access_token_expires_at=now + timedelta(minutes=15),
            refresh_token="opaque-refresh-token",
            session_id=UUID("00000000-0000-4000-8000-000000000002"),
            session_expires_at=now + timedelta(days=7),
            user_id=UUID("00000000-0000-4000-8000-000000000001"),
            is_staff=False,
        )


def client(settings: Settings, service) -> TestClient:
    application = create_app(settings)
    application.dependency_overrides[get_registration_service] = lambda: service
    return TestClient(application)


def registration_payload(**changes):
    payload = {
        "display_name": "Learning User",
        "email": "user@example.com",
        "password": "CorrectPassword1",
        "refresh_token_delivery": "body",
    }
    payload.update(changes)
    return payload


def test_body_registration_returns_the_existing_session_contract(settings: Settings) -> None:
    service = RegistrationResultService()
    with client(settings, service) as test_client:
        response = test_client.post("/api/v1/users", json=registration_payload())

    assert response.status_code == 201
    assert response.headers["cache-control"] == "no-store"
    assert response.json()["access_token"] == "signed-access-token"
    assert response.json()["refresh_token"] == "opaque-refresh-token"
    assert response.json()["identity"] == {
        "user_id": "00000000-0000-4000-8000-000000000001",
        "session_id": "00000000-0000-4000-8000-000000000002",
        "is_staff": False,
    }
    assert "set-cookie" not in response.headers
    assert service.commands[0].display_name == "Learning User"


def test_cookie_registration_never_exposes_refresh_token_in_json(settings: Settings) -> None:
    with client(settings, RegistrationResultService()) as test_client:
        response = test_client.post(
            "/api/v1/users",
            json=registration_payload(refresh_token_delivery="cookie"),
        )

    assert response.status_code == 201
    assert "refresh_token" not in response.json()
    cookie = response.headers["set-cookie"]
    assert "discordia_refresh=opaque-refresh-token" in cookie
    assert "HttpOnly" in cookie
    assert "SameSite=lax" in cookie
    assert "Path=/api/v1/users/sessions" in cookie


@pytest.mark.parametrize(
    ("error", "status_code", "code"),
    [
        (EmailAlreadyRegisteredError(), 409, "email_in_use"),
        (InvalidRegistrationEmailError(), 422, "invalid_email"),
        (WeakPasswordError(), 422, "weak_password"),
        (InvalidDisplayNameError(), 422, "invalid_display_name"),
    ],
)
def test_registration_policy_errors_are_stable_and_non_cacheable(
    settings: Settings,
    error: Exception,
    status_code: int,
    code: str,
) -> None:
    with client(settings, RegistrationResultService(error)) as test_client:
        response = test_client.post("/api/v1/users", json=registration_payload())

    assert response.status_code == status_code
    assert response.json()["code"] == code
    assert response.headers["cache-control"] == "no-store"


def test_structurally_invalid_registration_uses_scrubbed_error(settings: Settings) -> None:
    payload = registration_payload(password="x" * 129)
    with client(settings, RegistrationResultService()) as test_client:
        response = test_client.post("/api/v1/users", json=payload)

    assert response.status_code == 422
    assert response.json() == {
        "code": "invalid_request",
        "message": "Request body is invalid.",
    }
    assert "x" * 129 not in response.text


def test_registration_openapi_preserves_existing_invalid_email_component(
    settings: Settings,
) -> None:
    schema_names = set(create_app(settings).openapi()["components"]["schemas"])

    assert "InvalidEmailErrorResponse" in schema_names
    assert "InvalidRecoveryEmailErrorResponse" in schema_names
    assert not any(name.endswith("__InvalidEmailErrorResponse") for name in schema_names)
