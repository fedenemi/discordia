import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.core.config import GoogleSettings
from app.core.factory import create_app


def test_google_is_disabled_without_changing_existing_application_startup(settings):
    with TestClient(create_app(settings)) as client:
        response = client.post("/api/v1/users/sessions/federated/google/challenges", json={})
    assert response.status_code == 503
    assert response.json()["code"] == "federation_unavailable"
    assert response.headers["cache-control"] == "no-store"


def test_malformed_google_request_does_not_echo_sensitive_inputs(settings):
    with TestClient(create_app(settings)) as client:
        response = client.post(
            "/api/v1/users/sessions/federated/google",
            json={
                "challenge": "bad",
                "id_token": "private-provider-proof",
                "link_password": "private-password",
                "refresh_token_delivery": "ambiguous",
            },
        )
    assert response.status_code == 422
    assert "private-" not in response.text


@pytest.mark.parametrize(
    "value", ["not-a-client-id", "https://issuer.example", "bad.apps.googleusercontent.com/"]
)
def test_google_settings_rejects_wrong_audience_configuration(value):
    with pytest.raises(ValidationError):
        GoogleSettings(client_id=value)
