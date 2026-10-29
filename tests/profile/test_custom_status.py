"""Custom status uses the existing authenticated partial-profile contract."""

import pytest

from app.modules.profile.service import ProfileValidationError
from tests.profile.test_edit_profile import client, get_real_service


@pytest.mark.parametrize("value", ["a" * 64, "😀" * 64, "  Working  "])
def test_status_saved_trimmed_and_preserved_when_omitted(settings, value):
    service = get_real_service()
    with client(settings, service=service) as http:
        response = http.patch("/api/v1/users/me/profile", data={"custom_status": value})
        assert response.status_code == 200
        assert response.json()["custom_status"] == value.strip()
        renamed = http.patch("/api/v1/users/me/profile", data={"name": "New name"})
        assert renamed.json()["custom_status"] == value.strip()
        assert renamed.json()["description"] == "Profile description"
        assert http.get("/api/v1/users/me/profile").json()["custom_status"] == value.strip()


@pytest.mark.parametrize("value", ["", "   "])
def test_empty_form_status_clears_without_changing_name(settings, value):
    service = get_real_service()
    with client(settings, service=service) as http:
        assert (
            http.patch("/api/v1/users/me/profile", data={"custom_status": "Busy"}).status_code
            == 200
        )
        response = http.patch("/api/v1/users/me/profile", data={"custom_status": value})
        assert response.status_code == 200
        assert response.json()["custom_status"] == ""
        assert response.json()["name"] == "Ada Lovelace"
        assert response.headers["cache-control"] == "no-store"


@pytest.mark.parametrize("value", ["a" * 65, "😀" * 65, "bad\x00text"])
async def test_invalid_status_rejected_before_avatar_upload(value):
    service = get_real_service()

    class NoUpload:
        async def upload(self, *_args):
            pytest.fail("invalid text must not upload")

    service._avatar_storage = NoUpload()
    with pytest.raises(ProfileValidationError):
        await service.edit_my_profile(
            service._repository.profile.user_id,
            name=None,
            description=None,
            avatar_bytes=b"image",
            custom_status=value,
        )
    assert service._repository.profile.custom_status == ""


def test_status_requires_authentication(settings):
    service = get_real_service()
    with client(settings, service=service, authenticated=False) as http:
        assert (
            http.patch("/api/v1/users/me/profile", data={"custom_status": "Busy"}).status_code
            == 401
        )
    assert service._repository.profile.custom_status == ""
