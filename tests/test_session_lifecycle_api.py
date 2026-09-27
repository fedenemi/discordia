from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.factory import create_app
from app.modules.identity.sessions.lifecycle import (
    CurrentSessionIdentity,
    InvalidSessionError,
    RefreshedSession,
)
from app.modules.identity.sessions.router import get_session_lifecycle_service

USER_ID = UUID("00000000-0000-4000-8000-000000000001")
SESSION_ID = UUID("00000000-0000-4000-8000-000000000002")
PRESENTED_TOKEN = "a" * 43
REPLACEMENT_TOKEN = "b" * 43
NOW = datetime(2026, 9, 14, 12, 0, tzinfo=UTC)


class RecordingLifecycleService:
    def __init__(self, reject: bool = False) -> None:
        self.reject = reject
        self.validation_claims = []
        self.presented_refresh_tokens = []
        self.logout_refresh_tokens = []

    async def validate(self, claims) -> CurrentSessionIdentity:
        self.validation_claims.append(claims)
        if self.reject:
            raise InvalidSessionError
        return CurrentSessionIdentity(
            user_id=USER_ID,
            session_id=SESSION_ID,
            security_version=3,
            is_staff=True,
            expires_at=NOW + timedelta(days=1),
        )

    async def refresh(self, token: str) -> RefreshedSession:
        self.presented_refresh_tokens.append(token)
        if self.reject:
            raise InvalidSessionError
        return RefreshedSession(
            access_token="access-token",
            access_token_expires_at=NOW + timedelta(minutes=15),
            refresh_token=REPLACEMENT_TOKEN,
            session_expires_at=NOW + timedelta(days=1),
            user_id=USER_ID,
            session_id=SESSION_ID,
            security_version=3,
            is_staff=True,
        )

    async def logout(self, token: str | None) -> None:
        self.logout_refresh_tokens.append(token)


def trusted_settings(settings: Settings) -> Settings:
    return settings.model_copy(
        update={
            "auth": settings.auth.model_copy(
                update={"refresh_cookie_allowed_origins": ("http://web.example.test",)}
            )
        }
    )


def client(settings: Settings, session_lifecycle: RecordingLifecycleService) -> TestClient:
    application = create_app(settings)
    application.dependency_overrides[get_session_lifecycle_service] = lambda: session_lifecycle
    return TestClient(application)


def test_internal_validation_returns_only_current_identity(settings: Settings) -> None:
    session_lifecycle = RecordingLifecycleService()
    with client(settings, session_lifecycle) as test_client:
        response = test_client.post(
            "/internal/v1/session-validations",
            json={
                "user_id": str(USER_ID),
                "session_id": str(SESSION_ID),
                "security_version": 3,
            },
        )

    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == {
        "user_id": str(USER_ID),
        "session_id": str(SESSION_ID),
        "security_version": 3,
        "is_staff": True,
    }
    assert session_lifecycle.validation_claims[0].user_id == USER_ID


def test_internal_validation_uses_one_generic_current_state_error(settings: Settings) -> None:
    with client(settings, RecordingLifecycleService(reject=True)) as test_client:
        response = test_client.post(
            "/internal/v1/session-validations",
            json={
                "user_id": str(USER_ID),
                "session_id": str(SESSION_ID),
                "security_version": 3,
            },
        )

    assert response.status_code == 401
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == {
        "code": "invalid_session",
        "message": "Session is invalid or expired.",
    }


@pytest.mark.parametrize("coerced_version", [True, 1.0, "1"])
def test_internal_validation_requires_a_strict_integer_security_version(
    settings: Settings,
    coerced_version,
) -> None:
    with client(settings, RecordingLifecycleService()) as test_client:
        response = test_client.post(
            "/internal/v1/session-validations",
            json={
                "user_id": str(USER_ID),
                "session_id": str(SESSION_ID),
                "security_version": coerced_version,
            },
        )

    assert response.status_code == 422
    assert response.json()["code"] == "invalid_request"


def test_native_refresh_rotates_only_through_the_response_body(settings: Settings) -> None:
    session_lifecycle = RecordingLifecycleService()
    with client(settings, session_lifecycle) as test_client:
        response = test_client.post(
            "/api/v1/users/sessions/refresh",
            json={"refresh_token": PRESENTED_TOKEN},
        )

    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.json()["refresh_token"] == REPLACEMENT_TOKEN
    assert "set-cookie" not in response.headers
    assert session_lifecycle.presented_refresh_tokens == [PRESENTED_TOKEN]


@pytest.mark.parametrize("secure", [False, True])
def test_browser_refresh_requires_origin_and_rotates_only_the_cookie(
    settings: Settings,
    secure: bool,
) -> None:
    session_lifecycle = RecordingLifecycleService()
    configured = trusted_settings(settings)
    configured = configured.model_copy(
        update={"auth": configured.auth.model_copy(update={"refresh_cookie_secure": secure})}
    )
    with client(configured, session_lifecycle) as test_client:
        test_client.cookies.set("discordia_refresh", PRESENTED_TOKEN, path="/api/v1/users/sessions")
        response = test_client.post(
            "/api/v1/users/sessions/refresh",
            headers={"Origin": "http://web.example.test"},
        )

    assert response.status_code == 200
    assert "refresh_token" not in response.json()
    assert f"discordia_refresh={REPLACEMENT_TOKEN}" in response.headers["set-cookie"]
    assert "expires=" in response.headers["set-cookie"].lower()
    assert "Max-Age" not in response.headers["set-cookie"]
    assert f"SameSite={'none' if secure else 'lax'}" in response.headers["set-cookie"]
    assert ("Secure" in response.headers["set-cookie"]) is secure
    assert ("Partitioned" in response.headers["set-cookie"]) is secure
    assert session_lifecycle.presented_refresh_tokens == [PRESENTED_TOKEN]


@pytest.mark.parametrize("secure", [False, True])
def test_browser_refresh_rejects_an_untrusted_origin_before_rotation(
    settings: Settings, secure: bool
) -> None:
    session_lifecycle = RecordingLifecycleService()
    configured = trusted_settings(settings)
    configured = configured.model_copy(
        update={"auth": configured.auth.model_copy(update={"refresh_cookie_secure": secure})}
    )
    with client(configured, session_lifecycle) as test_client:
        test_client.cookies.set("discordia_refresh", PRESENTED_TOKEN, path="/api/v1/users/sessions")
        response = test_client.post(
            "/api/v1/users/sessions/refresh",
            headers={"Origin": "https://attacker.example"},
        )

    assert response.status_code == 403
    assert response.json()["code"] == "untrusted_origin"
    assert session_lifecycle.presented_refresh_tokens == []


@pytest.mark.parametrize(
    "request_body",
    [
        None,
        {"refresh_token": "malformed"},
        {"refresh_token": PRESENTED_TOKEN},
    ],
    ids=["missing", "malformed", "noncurrent"],
)
def test_refresh_uses_one_error_for_all_unusable_credentials(
    settings: Settings,
    request_body: dict[str, str] | None,
) -> None:
    with client(settings, RecordingLifecycleService(reject=True)) as test_client:
        response = test_client.post(
            "/api/v1/users/sessions/refresh",
            json=request_body,
        )

    assert response.status_code == 401
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == {
        "code": "invalid_session",
        "message": "Session is invalid or expired.",
    }


def test_refresh_rejects_ambiguous_or_noncurrent_credentials(settings: Settings) -> None:
    session_lifecycle = RecordingLifecycleService(reject=True)
    with client(trusted_settings(settings), session_lifecycle) as test_client:
        test_client.cookies.set("discordia_refresh", PRESENTED_TOKEN, path="/api/v1/users/sessions")
        ambiguous = test_client.post(
            "/api/v1/users/sessions/refresh",
            headers={"Origin": "http://web.example.test"},
            json={"refresh_token": PRESENTED_TOKEN},
        )
        test_client.cookies.clear()
        rejected = test_client.post(
            "/api/v1/users/sessions/refresh",
            json={"refresh_token": PRESENTED_TOKEN},
        )

    assert ambiguous.status_code == 422
    assert ambiguous.json()["code"] == "invalid_request"
    assert rejected.status_code == 401
    assert rejected.json()["code"] == "invalid_session"


@pytest.mark.parametrize("secure", [False, True])
def test_cookie_logout_is_idempotent_and_clears_browser_state(
    settings: Settings, secure: bool
) -> None:
    session_lifecycle = RecordingLifecycleService()
    configured = trusted_settings(settings)
    configured = configured.model_copy(
        update={"auth": configured.auth.model_copy(update={"refresh_cookie_secure": secure})}
    )
    with client(configured, session_lifecycle) as test_client:
        test_client.cookies.set("discordia_refresh", PRESENTED_TOKEN, path="/api/v1/users/sessions")
        first = test_client.delete(
            "/api/v1/users/sessions/current",
            headers={"Origin": "http://web.example.test"},
        )
        test_client.cookies.clear()
        second = test_client.delete("/api/v1/users/sessions/current")

    assert first.status_code == 204
    assert first.headers["cache-control"] == "no-store"
    assert "discordia_refresh=" in first.headers["set-cookie"]
    assert "Max-Age=0" in first.headers["set-cookie"]
    assert f"SameSite={'none' if secure else 'lax'}" in first.headers["set-cookie"]
    assert ("Secure" in first.headers["set-cookie"]) is secure
    assert ("Partitioned" in first.headers["set-cookie"]) is secure
    assert second.status_code == 204
    assert session_lifecycle.logout_refresh_tokens == [PRESENTED_TOKEN, None]


@pytest.mark.parametrize("secure", [False, True])
def test_cookie_logout_rejects_an_untrusted_origin_before_revocation(
    settings: Settings,
    secure: bool,
) -> None:
    session_lifecycle = RecordingLifecycleService()
    configured = trusted_settings(settings)
    configured = configured.model_copy(
        update={"auth": configured.auth.model_copy(update={"refresh_cookie_secure": secure})}
    )
    with client(configured, session_lifecycle) as test_client:
        test_client.cookies.set("discordia_refresh", PRESENTED_TOKEN, path="/api/v1/users/sessions")
        response = test_client.delete(
            "/api/v1/users/sessions/current",
            headers={"Origin": "https://attacker.example"},
        )

    assert response.status_code == 403
    assert response.json()["code"] == "untrusted_origin"
    assert session_lifecycle.logout_refresh_tokens == []


def test_logout_treats_a_malformed_credential_as_an_idempotent_success(
    settings: Settings,
) -> None:
    session_lifecycle = RecordingLifecycleService()
    with client(settings, session_lifecycle) as test_client:
        response = test_client.request(
            "DELETE",
            "/api/v1/users/sessions/current",
            json={"refresh_token": "malformed"},
        )

    assert response.status_code == 204
    assert session_lifecycle.logout_refresh_tokens == ["malformed"]
