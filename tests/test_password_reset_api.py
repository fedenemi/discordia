from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.factory import create_app
from app.modules.identity.passwords import WeakPasswordError
from app.modules.identity.recovery.reset import (
    InvalidRecoveryLinkError,
    PasswordConfirmationMismatchError,
)
from app.modules.identity.recovery.router import get_password_reset_service


class PasswordResetResultService:
    def __init__(self, error: Exception | None = None) -> None:
        self.error = error
        self.commands = []

    async def reset(self, command) -> None:
        self.commands.append(command)
        if self.error is not None:
            raise self.error


def client(settings: Settings, service) -> TestClient:
    application = create_app(settings)
    application.dependency_overrides[get_password_reset_service] = lambda: service
    return TestClient(application)


def payload() -> dict[str, str]:
    return {
        "reset_id": "00000000-0000-4000-8000-000000000301",
        "token": "r" * 43,
        "new_password": "CorrectPassword1",
        "new_password_confirmation": "CorrectPassword1",
    }


def test_success_is_non_cacheable_and_creates_no_session_response(settings: Settings) -> None:
    service = PasswordResetResultService()
    with client(settings, service) as test_client:
        response = test_client.post("/api/v1/users/password-resets", json=payload())

    assert response.status_code == 204
    assert response.content == b""
    assert response.headers["cache-control"] == "no-store"
    assert service.commands[0].new_password == "CorrectPassword1"


def test_every_unusable_link_has_one_stable_error(settings: Settings) -> None:
    service = PasswordResetResultService(InvalidRecoveryLinkError())
    malformed_payload = payload()
    malformed_payload.update({"reset_id": "", "token": ""})
    with client(settings, service) as test_client:
        responses = [
            test_client.post("/api/v1/users/password-resets", json=submitted)
            for submitted in (payload(), malformed_payload)
        ]

    for response in responses:
        assert response.status_code == 400
        assert response.json() == {
            "code": "invalid_recovery_link",
            "message": "Password recovery link is invalid or expired.",
        }
        assert response.headers["cache-control"] == "no-store"


def test_password_errors_are_actionable_without_reflecting_values(settings: Settings) -> None:
    cases = [
        (WeakPasswordError(), "weak_password"),
        (PasswordConfirmationMismatchError(), "password_confirmation_mismatch"),
    ]
    for error, expected_code in cases:
        with client(settings, PasswordResetResultService(error)) as test_client:
            response = test_client.post("/api/v1/users/password-resets", json=payload())

        assert response.status_code == 422
        assert response.json()["code"] == expected_code
        assert "CorrectPassword1" not in response.text
        assert response.headers["cache-control"] == "no-store"


def test_structurally_invalid_reset_scrubs_password_input(settings: Settings) -> None:
    submitted = payload()
    submitted["unexpected"] = "CorrectPassword1"
    with client(settings, PasswordResetResultService()) as test_client:
        response = test_client.post("/api/v1/users/password-resets", json=submitted)

    assert response.status_code == 422
    assert response.json() == {
        "code": "invalid_request",
        "message": "Request body is invalid.",
    }
    assert "CorrectPassword1" not in response.text
