from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.factory import create_app
from app.modules.identity.sessions.login import EstablishedSession
from app.modules.identity.two_factor.router import (
    get_two_factor_management_service,
    get_two_factor_verification_service,
)
from app.modules.identity.two_factor.service import (
    ConfirmedTotpEnrollment,
    EstablishedTwoFactorSession,
    InvalidTwoFactorCodeError,
    StartedTotpEnrollment,
    TwoFactorState,
)

USER_ID = UUID("00000000-0000-4000-8000-000000000001")
NOW = datetime(2026, 10, 22, 12, 0, tzinfo=UTC)
DEFAULT_SERVICE = object()


class ManagementService:
    async def state(self, user_id: UUID) -> TwoFactorState:
        assert user_id == USER_ID
        return TwoFactorState(enabled=True, confirmed_at=NOW)

    async def start(self, user_id: UUID) -> StartedTotpEnrollment:
        assert user_id == USER_ID
        return StartedTotpEnrollment(
            provisioning_uri="otpauth://totp/Discordia%3Auser%40example.test?secret=SECRET",
            expires_at=NOW + timedelta(minutes=10),
        )

    async def confirm(self, user_id: UUID, code: str) -> ConfirmedTotpEnrollment:
        assert user_id == USER_ID
        assert code == "123456"
        return ConfirmedTotpEnrollment(
            recovery_codes=("AAAA-BBBB-CCCC", "DDDD-EEEE-FFFF"),
            confirmed_at=NOW,
        )

    async def disable(self, user_id: UUID, password: str) -> None:
        assert user_id == USER_ID
        assert password == "correct-password"


class VerificationService:
    async def establish(self, command) -> EstablishedTwoFactorSession:
        assert command.challenge == "opaque-challenge"
        assert command.totp_code == "123456"
        assert command.recovery_code is None
        return EstablishedTwoFactorSession(
            session=EstablishedSession(
                access_token="signed-access-token",
                access_token_expires_at=NOW + timedelta(minutes=15),
                refresh_token="opaque-refresh-token",
                session_id=UUID("00000000-0000-4000-8000-000000000002"),
                session_expires_at=NOW + timedelta(days=7),
                user_id=USER_ID,
                is_staff=False,
            ),
            refresh_token_delivery="body",
        )


class RejectingVerificationService:
    async def establish(self, _command):
        raise InvalidTwoFactorCodeError


def client(
    settings: Settings,
    *,
    management=DEFAULT_SERVICE,
    verification=DEFAULT_SERVICE,
) -> TestClient:
    application = create_app(settings)
    if management is DEFAULT_SERVICE:
        management = ManagementService()
    if verification is DEFAULT_SERVICE:
        verification = VerificationService()
    if management is not None:
        application.dependency_overrides[get_two_factor_management_service] = lambda: management
    if verification is not None:
        application.dependency_overrides[get_two_factor_verification_service] = lambda: verification
    return TestClient(application)


def authenticated_headers() -> dict[str, str]:
    return {"X-Discordia-User-Id": str(USER_ID)}


def test_authenticated_management_contract_is_non_cacheable(settings: Settings) -> None:
    with client(settings) as test_client:
        state = test_client.get("/api/v1/users/me/two-factor", headers=authenticated_headers())
        started = test_client.post(
            "/api/v1/users/me/two-factor/totp",
            headers=authenticated_headers(),
        )
        confirmed = test_client.post(
            "/api/v1/users/me/two-factor/totp/confirmation",
            headers=authenticated_headers(),
            json={"code": "123456"},
        )
        disabled = test_client.request(
            "DELETE",
            "/api/v1/users/me/two-factor",
            headers=authenticated_headers(),
            json={"password": "correct-password"},
        )

    assert state.status_code == 200
    assert state.json() == {"enabled": True, "confirmed_at": "2026-10-22T12:00:00Z"}
    assert started.status_code == 201
    assert started.json()["provisioning_uri"].startswith("otpauth://")
    assert confirmed.status_code == 200
    assert confirmed.json()["recovery_codes"] == [
        "AAAA-BBBB-CCCC",
        "DDDD-EEEE-FFFF",
    ]
    assert disabled.status_code == 204
    for response in (state, started, confirmed, disabled):
        assert response.headers["cache-control"] == "no-store"


def test_two_factor_challenge_creates_standard_body_session(settings: Settings) -> None:
    with client(settings) as test_client:
        response = test_client.post(
            "/api/v1/users/sessions/two-factor",
            json={"challenge": "opaque-challenge", "totp_code": "123456"},
        )

    assert response.status_code == 201
    assert response.headers["cache-control"] == "no-store"
    assert response.json()["access_token"] == "signed-access-token"
    assert response.json()["refresh_token"] == "opaque-refresh-token"
    assert "set-cookie" not in response.headers


@pytest.mark.parametrize(
    "body",
    [
        {"challenge": "opaque-challenge"},
        {
            "challenge": "opaque-challenge",
            "totp_code": "123456",
            "recovery_code": "AAAA-BBBB",
        },
        {"challenge": "opaque-challenge", "totp_code": "12not6"},
    ],
)
def test_verification_requires_exactly_one_bounded_factor(
    settings: Settings,
    body: dict[str, str],
) -> None:
    with client(settings) as test_client:
        response = test_client.post("/api/v1/users/sessions/two-factor", json=body)

    assert response.status_code == 422
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == {
        "code": "invalid_request",
        "message": "Request body is invalid.",
    }


def test_invalid_code_uses_stable_error_without_reflecting_secret(settings: Settings) -> None:
    submitted = "654321"
    with client(settings, verification=RejectingVerificationService()) as test_client:
        response = test_client.post(
            "/api/v1/users/sessions/two-factor",
            json={"challenge": "opaque-challenge", "totp_code": submitted},
        )

    assert response.status_code == 401
    assert response.json() == {
        "code": "invalid_two_factor_code",
        "message": "Two-factor code is invalid or expired.",
    }
    assert submitted not in response.text


def test_disabled_runtime_fails_closed_without_handling_management_secrets(
    settings: Settings,
) -> None:
    with client(settings, management=None, verification=None) as test_client:
        response = test_client.request(
            "DELETE",
            "/api/v1/users/me/two-factor",
            headers=authenticated_headers(),
            json={"password": "do-not-reflect"},
        )

    assert response.status_code == 503
    assert response.json()["code"] == "two_factor_unavailable"
    assert "do-not-reflect" not in response.text
