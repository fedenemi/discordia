from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.factory import create_app
from app.modules.identity.sessions.login import (
    EstablishedSession,
    InvalidCredentialsError,
    PendingTwoFactorChallenge,
)
from app.modules.identity.sessions.router import get_login_service


class SuccessfulLoginService:
    async def establish(self, _command) -> EstablishedSession:
        now = datetime(2026, 9, 10, 12, 0, tzinfo=UTC)
        return EstablishedSession(
            access_token="signed-access-token",
            access_token_expires_at=now + timedelta(minutes=15),
            refresh_token="opaque-refresh-token",
            session_id=UUID("00000000-0000-4000-8000-000000000002"),
            session_expires_at=now + timedelta(days=7),
            user_id=UUID("00000000-0000-4000-8000-000000000001"),
            is_staff=False,
        )


class RejectedLoginService:
    async def establish(self, _command) -> EstablishedSession:
        raise InvalidCredentialsError


class TwoFactorLoginService:
    async def establish(self, _command) -> PendingTwoFactorChallenge:
        now = datetime(2026, 9, 10, 12, 0, tzinfo=UTC)
        return PendingTwoFactorChallenge(
            challenge="opaque-first-factor-proof",
            expires_at=now + timedelta(minutes=5),
        )


def client(settings: Settings, service) -> TestClient:
    application = create_app(settings)
    application.dependency_overrides[get_login_service] = lambda: service
    return TestClient(application)


@pytest.mark.parametrize("secure", [False, True])
def test_cookie_delivery_never_exposes_refresh_token_in_json(
    settings: Settings, secure: bool
) -> None:
    auth = settings.auth.model_copy(update={"refresh_cookie_secure": secure})
    configured = settings.model_copy(update={"auth": auth})
    with client(configured, SuccessfulLoginService()) as test_client:
        response = test_client.post(
            "/api/v1/users/sessions",
            json={
                "email": "user@example.test",
                "password": "correct-password",
                "refresh_token_delivery": "cookie",
            },
        )

    assert response.status_code == 201
    assert response.headers["cache-control"] == "no-store"
    assert "refresh_token" not in response.json()
    cookie = response.headers["set-cookie"]
    assert "discordia_refresh=opaque-refresh-token" in cookie
    assert "HttpOnly" in cookie
    assert f"SameSite={'none' if secure else 'lax'}" in cookie
    assert "Path=/api/v1/users/sessions" in cookie
    assert ("Secure" in cookie) is secure
    assert ("Partitioned" in cookie) is secure


def test_body_delivery_never_sets_refresh_cookie(settings: Settings) -> None:
    with client(settings, SuccessfulLoginService()) as test_client:
        response = test_client.post(
            "/api/v1/users/sessions",
            json={
                "email": "user@example.test",
                "password": "correct-password",
                "refresh_token_delivery": "body",
            },
        )

    assert response.status_code == 201
    assert response.json()["refresh_token"] == "opaque-refresh-token"
    assert "set-cookie" not in response.headers


def test_rejected_login_returns_the_stable_generic_error(settings: Settings) -> None:
    with client(settings, RejectedLoginService()) as test_client:
        response = test_client.post(
            "/api/v1/users/sessions",
            json={
                "email": "unknown@example.test",
                "password": "candidate-password",
                "refresh_token_delivery": "body",
            },
        )

    assert response.status_code == 401
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == {
        "code": "invalid_credentials",
        "message": "Invalid email or password.",
    }


def test_two_factor_login_returns_challenge_without_session_credentials(
    settings: Settings,
) -> None:
    with client(settings, TwoFactorLoginService()) as test_client:
        response = test_client.post(
            "/api/v1/users/sessions",
            json={
                "email": "user@example.test",
                "password": "correct-password",
                "refresh_token_delivery": "body",
            },
        )

    assert response.status_code == 202
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == {
        "two_factor_required": True,
        "challenge": "opaque-first-factor-proof",
        "expires_at": "2026-09-10T12:05:00Z",
    }
    assert "access_token" not in response.text
    assert "refresh_token" not in response.text
    assert "set-cookie" not in response.headers


def test_invalid_request_never_reflects_the_submitted_password(settings: Settings) -> None:
    submitted_password = "p" * 129
    with client(settings, SuccessfulLoginService()) as test_client:
        response = test_client.post(
            "/api/v1/users/sessions",
            json={
                "email": "user@example.test",
                "password": submitted_password,
                "refresh_token_delivery": "body",
            },
        )

    assert response.status_code == 422
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == {
        "code": "invalid_request",
        "message": "Request body is invalid.",
    }
    assert submitted_password not in response.text
