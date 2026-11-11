"""Exercise the public preference input and internal snapshot boundary."""

from uuid import uuid4

import pytest

from tests.profile.test_edit_profile import USER_ID, client, get_real_service


@pytest.mark.parametrize("value", ["automatic", "do_not_disturb", "invisible"])
def test_valid_and_omitted_preferences(settings, value):
    service = get_real_service()
    with client(settings, service=service) as http:
        assert http.get("/api/v1/users/me/profile").json()["activity_preference"] == "automatic"
        response = http.patch("/api/v1/users/me/profile", data={"activity_preference": value})
        assert response.status_code == 200
        assert response.json()["activity_preference"] == value
        assert (
            http.patch("/api/v1/users/me/profile", data={"name": "Changed"}).json()[
                "activity_preference"
            ]
            == value
        )


@pytest.mark.parametrize("value", ["", "null", "offline", " automatic "])
def test_invalid_preference_is_rejected(settings, value):
    with client(settings, service=get_real_service()) as http:
        assert (
            http.patch("/api/v1/users/me/profile", data={"activity_preference": value}).status_code
            == 422
        )


def test_preference_requires_identity(settings):
    with client(settings, service=get_real_service(), authenticated=False) as http:
        assert (
            http.patch(
                "/api/v1/users/me/profile", data={"activity_preference": "invisible"}
            ).status_code
            == 401
        )


def test_internal_lookup_is_bounded_and_omits_unknown(settings):
    from app.core.config import InternalServiceSettings

    settings.internal_service = InternalServiceSettings(credential="test-service-credential")
    service = get_real_service()

    async def lookup(ids):
        return [(USER_ID, "invisible", 123)] if USER_ID in ids else []

    service._repository.find_activity_preferences = lookup
    with client(settings, service=service) as http:
        assert (
            http.post(
                "/internal/v1/activity-preferences", json={"user_ids": [str(USER_ID)]}
            ).status_code
            == 401
        )
        http.headers["X-Service-Authorization"] = "test-service-credential"
        response = http.post(
            "/internal/v1/activity-preferences", json={"user_ids": [str(USER_ID), str(uuid4())]}
        )
        assert response.status_code == 200
        assert response.json() == [
            {
                "user_id": str(USER_ID),
                "activity_preference": "invisible",
                "activity_preference_version": "123",
            }
        ]
        assert response.headers["cache-control"] == "no-store"
        assert (
            http.post("/internal/v1/activity-preferences", json={"user_ids": []}).status_code == 422
        )
