from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.factory import create_app
from app.modules.identity.recovery.router import get_recovery_service
from app.modules.identity.recovery.service import InvalidRecoveryEmailError


class RecoveryResultService:
    def __init__(self, error: Exception | None = None) -> None:
        self.error = error
        self.commands = []

    async def request(self, command) -> None:
        self.commands.append(command)
        if self.error is not None:
            raise self.error


def client(settings: Settings, service=None) -> TestClient:
    application = create_app(settings)
    if service is not None:
        application.dependency_overrides[get_recovery_service] = lambda: service
    return TestClient(application)


def test_valid_recovery_outcomes_share_one_non_cacheable_response(settings: Settings) -> None:
    service = RecoveryResultService()
    with client(settings, service) as test_client:
        responses = [
            test_client.post(
                "/api/v1/users/password-recovery-requests",
                json={"email": email},
            )
            for email in ("known@example.com", "unknown@example.com", "throttled@example.com")
        ]

    assert {response.status_code for response in responses} == {202}
    assert {response.headers["cache-control"] for response in responses} == {"no-store"}
    assert {response.text for response in responses} == {
        '{"message":"If an account exists for that email, a password recovery email will be sent."}'
    }
    assert [command.email for command in service.commands] == [
        "known@example.com",
        "unknown@example.com",
        "throttled@example.com",
    ]


def test_invalid_recovery_email_is_stable_and_non_cacheable(settings: Settings) -> None:
    with client(settings, RecoveryResultService(InvalidRecoveryEmailError())) as test_client:
        response = test_client.post(
            "/api/v1/users/password-recovery-requests",
            json={"email": "invalid"},
        )

    assert response.status_code == 422
    assert response.json() == {"code": "invalid_email", "message": "Email format is invalid."}
    assert response.headers["cache-control"] == "no-store"


def test_structurally_invalid_recovery_request_uses_scrubbed_error(settings: Settings) -> None:
    submitted_email = "x" * 255
    with client(settings, RecoveryResultService()) as test_client:
        response = test_client.post(
            "/api/v1/users/password-recovery-requests",
            json={"email": submitted_email},
        )

    assert response.status_code == 422
    assert response.json() == {
        "code": "invalid_request",
        "message": "Request body is invalid.",
    }
    assert submitted_email not in response.text


def test_disabled_recovery_fails_closed_without_key_material(settings: Settings) -> None:
    with client(settings) as test_client:
        response = test_client.post(
            "/api/v1/users/password-recovery-requests",
            json={"email": "learner@example.com"},
        )

    assert response.status_code == 503
    assert response.json() == {
        "code": "recovery_unavailable",
        "message": "Password recovery is temporarily unavailable.",
    }
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["retry-after"] == "60"
