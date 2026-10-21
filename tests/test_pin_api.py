from datetime import UTC, datetime, timedelta
from uuid import UUID

from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.factory import create_app
from app.modules.identity.pin.router import (
    get_pin_authentication_service,
    get_pin_enrollment_service,
)
from app.modules.identity.pin.service import (
    EnrolledPinCredential,
    InvalidPinCredentialsError,
    PinEnrollmentUnavailableError,
    PinTemporarilyLockedError,
)
from app.modules.identity.sessions.login import EstablishedSession

USER_ID = UUID("00000000-0000-4000-8000-000000000001")
DEVICE_CREDENTIAL = "d" * 43


class EnrollmentServiceStub:
    def __init__(self, error: Exception | None = None) -> None:
        self.error = error
        self.commands = []

    async def enroll(self, command):
        self.commands.append(command)
        if self.error is not None:
            raise self.error
        return EnrolledPinCredential(
            device_credential=DEVICE_CREDENTIAL,
            created_at=datetime(2026, 10, 20, tzinfo=UTC),
        )


class AuthenticationServiceStub:
    def __init__(self, error: Exception | None = None) -> None:
        self.error = error
        self.commands = []

    async def establish(self, command):
        self.commands.append(command)
        if self.error is not None:
            raise self.error
        now = datetime(2026, 10, 20, tzinfo=UTC)
        return EstablishedSession(
            access_token="access-token",
            access_token_expires_at=now + timedelta(minutes=15),
            refresh_token="refresh-token",
            session_id=UUID("00000000-0000-4000-8000-000000000003"),
            session_expires_at=now + timedelta(days=7),
            user_id=USER_ID,
            is_staff=False,
        )


def client(
    settings: Settings,
    enrollment_service=None,
    authentication_service=None,
) -> TestClient:
    application = create_app(settings)
    if enrollment_service is not None:
        application.dependency_overrides[get_pin_enrollment_service] = lambda: enrollment_service
    if authentication_service is not None:
        application.dependency_overrides[get_pin_authentication_service] = lambda: (
            authentication_service
        )
    return TestClient(application)


def test_authenticated_user_enrolls_a_pin_and_receives_one_device_credential(
    settings: Settings,
) -> None:
    service = EnrollmentServiceStub()
    with client(settings, enrollment_service=service) as test_client:
        response = test_client.post(
            "/api/v1/users/me/pin-credentials",
            headers={"X-Discordia-User-Id": str(USER_ID)},
            json={"pin": "123456"},
        )

    assert response.status_code == 201
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == {
        "device_credential": DEVICE_CREDENTIAL,
        "created_at": "2026-10-20T00:00:00Z",
    }
    assert service.commands[0].user_id == USER_ID
    assert service.commands[0].pin == "123456"


def test_pin_enrollment_requires_gateway_authenticated_identity(settings: Settings) -> None:
    service = EnrollmentServiceStub()
    with client(settings, enrollment_service=service) as test_client:
        response = test_client.post(
            "/api/v1/users/me/pin-credentials",
            json={"pin": "123456"},
        )

    assert response.status_code == 401
    assert response.headers["cache-control"] == "no-store"
    assert service.commands == []


def test_pin_login_returns_the_existing_native_session_contract(settings: Settings) -> None:
    service = AuthenticationServiceStub()
    with client(settings, authentication_service=service) as test_client:
        response = test_client.post(
            "/api/v1/users/sessions/pin",
            json={"device_credential": DEVICE_CREDENTIAL, "pin": "123456"},
        )

    assert response.status_code == 201
    assert response.headers["cache-control"] == "no-store"
    assert response.json()["access_token"] == "access-token"
    assert response.json()["refresh_token"] == "refresh-token"
    assert "set-cookie" not in response.headers
    assert service.commands[0].device_credential == DEVICE_CREDENTIAL


def test_invalid_pin_uses_a_stable_non_cacheable_error(settings: Settings) -> None:
    with client(
        settings,
        authentication_service=AuthenticationServiceStub(InvalidPinCredentialsError()),
    ) as test_client:
        response = test_client.post(
            "/api/v1/users/sessions/pin",
            json={"device_credential": DEVICE_CREDENTIAL, "pin": "000000"},
        )

    assert response.status_code == 401
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == {
        "code": "invalid_pin_credentials",
        "message": "Device credential or PIN is invalid.",
    }


def test_temporary_lock_requires_full_login_and_reports_retry_time(settings: Settings) -> None:
    retry_at = datetime(2026, 10, 20, 0, 15, tzinfo=UTC)
    with client(
        settings,
        authentication_service=AuthenticationServiceStub(PinTemporarilyLockedError(retry_at)),
    ) as test_client:
        response = test_client.post(
            "/api/v1/users/sessions/pin",
            json={"device_credential": DEVICE_CREDENTIAL, "pin": "000000"},
        )

    assert response.status_code == 423
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == {
        "code": "pin_temporarily_locked",
        "message": "PIN access is temporarily locked; use email and password.",
        "retry_at": "2026-10-20T00:15:00Z",
    }


def test_enrollment_race_returns_a_neutral_error(settings: Settings) -> None:
    with client(
        settings,
        enrollment_service=EnrollmentServiceStub(PinEnrollmentUnavailableError()),
    ) as test_client:
        response = test_client.post(
            "/api/v1/users/me/pin-credentials",
            headers={"X-Discordia-User-Id": str(USER_ID)},
            json={"pin": "123456"},
        )

    assert response.status_code == 401
    assert response.json()["code"] == "pin_enrollment_unavailable"


def test_pin_inputs_reject_short_nondigit_and_extra_values_without_reflection(
    settings: Settings,
) -> None:
    service = AuthenticationServiceStub()
    invalid_pin = "12345-secret"
    with client(settings, authentication_service=service) as test_client:
        response = test_client.post(
            "/api/v1/users/sessions/pin",
            json={
                "device_credential": DEVICE_CREDENTIAL,
                "pin": invalid_pin,
                "unexpected": True,
            },
        )

    assert response.status_code == 422
    assert response.json() == {
        "code": "invalid_request",
        "message": "Request body is invalid.",
    }
    assert invalid_pin not in response.text
    assert service.commands == []
