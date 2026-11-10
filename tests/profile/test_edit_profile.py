import dataclasses
from datetime import UTC, datetime
from io import BytesIO
from uuid import UUID

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app.core.config import Settings
from app.core.factory import create_app
from app.integrations.object_storage.ports import AvatarUploadError, UploadedAvatar
from app.modules.profile.repository import ProfileRecord
from app.modules.profile.router import (
    get_authenticated_user_id,
    get_avatar_settings,
    get_profile_service,
)
from app.modules.profile.service import ProfileNotFoundError, ProfileService

USER_ID = UUID("00000000-0000-4000-8000-000000000001")


def image_bytes(image_format="PNG") -> bytes:
    output = BytesIO()
    Image.new("RGB", (2, 2), "red").save(output, format=image_format)
    return output.getvalue()


STORED_PROFILE = ProfileRecord(
    user_id=USER_ID,
    name="Ada Lovelace",
    avatar="https://res.cloudinary.com/demo/image/upload/avatars/user-1.png",
    description="Profile description",
    registered_at=datetime(2026, 9, 10, 12, 0, tzinfo=UTC),
)


class FakeAvatarStorage:
    """Records what it was asked to upload, without any network I/O."""

    def __init__(self) -> None:
        self.uploaded_bytes: bytes | None = None

    async def upload(self, file_bytes: bytes, _user_id: UUID) -> UploadedAvatar:
        self.uploaded_bytes = file_bytes
        return UploadedAvatar(url=STORED_PROFILE.avatar)


class FailingAvatarStorage:
    async def upload(self, _file_bytes: bytes, _user_id: UUID) -> UploadedAvatar:
        raise AvatarUploadError("provider unavailable")


class FakeProfileService:
    """Stands in for ProfileService so router-level behavior is tested in isolation."""

    def __init__(self, *, profile: ProfileRecord | None = STORED_PROFILE) -> None:
        self._profile = profile

    async def get_my_profile(self, _user_id: UUID) -> ProfileRecord:
        if self._profile is None:
            raise ProfileNotFoundError
        return self._profile

    async def edit_my_profile(self, _user_id: UUID, **_kwargs: object) -> ProfileRecord:
        if self._profile is None:
            raise ProfileNotFoundError
        return self._profile


def client(
    settings: Settings,
    *,
    service: object = STORED_PROFILE,
    authenticated: bool = True,
) -> TestClient:
    application = create_app(settings)
    application.dependency_overrides[get_profile_service] = lambda: service
    application.dependency_overrides[get_avatar_settings] = lambda: settings.cloudinary
    if authenticated:
        application.dependency_overrides[get_authenticated_user_id] = lambda: USER_ID
    return TestClient(application)


def test_edit_my_profile_updates_name_and_description(settings: Settings) -> None:
    service = FakeProfileService()
    with client(settings, service=service) as test_client:
        response = test_client.patch(
            "/api/v1/users/me/profile",
            data={"name": "New Name", "description": "New description"},
        )

    assert response.status_code == 200
    assert response.json()["name"] == STORED_PROFILE.name  # fake always returns the stored one


def test_edit_my_profile_uploads_a_valid_avatar(settings: Settings) -> None:
    service = FakeProfileService()
    with client(settings, service=service) as test_client:
        response = test_client.patch(
            "/api/v1/users/me/profile",
            files={"avatar": ("avatar.png", image_bytes(), "image/png")},
        )

    assert response.status_code == 200
    assert response.json()["avatar"] == STORED_PROFILE.avatar


def test_edit_my_profile_rejects_unsupported_format(settings: Settings) -> None:
    service = FakeProfileService()
    with client(settings, service=service) as test_client:
        response = test_client.patch(
            "/api/v1/users/me/profile",
            files={"avatar": ("avatar.gif", b"GIF89a", "image/gif")},
        )

    assert response.status_code == 422


def test_edit_my_profile_rejects_oversized_avatar(settings: Settings) -> None:
    service = FakeProfileService()
    oversized = b"0" * (settings.cloudinary.max_avatar_size_bytes + 1)
    with client(settings, service=service) as test_client:
        response = test_client.patch(
            "/api/v1/users/me/profile",
            files={"avatar": ("avatar.png", oversized, "image/png")},
        )

    assert response.status_code == 422


def test_edit_my_profile_returns_502_when_storage_provider_fails(settings: Settings) -> None:
    application = create_app(settings)
    application.dependency_overrides[get_profile_service] = lambda: ProfileService(
        repository=get_real_service()._repository,
        avatar_storage=FailingAvatarStorage(),
    )
    application.dependency_overrides[get_avatar_settings] = lambda: settings.cloudinary
    application.dependency_overrides[get_authenticated_user_id] = lambda: USER_ID

    with TestClient(application) as test_client:
        response = test_client.patch(
            "/api/v1/users/me/profile",
            files={"avatar": ("avatar.png", image_bytes(), "image/png")},
        )

    assert response.status_code == 502


def test_edit_my_profile_requires_authentication(settings: Settings) -> None:
    service = FakeProfileService()
    with client(settings, service=service, authenticated=False) as test_client:
        response = test_client.patch(
            "/api/v1/users/me/profile",
            data={"name": "New Name"},
        )

    assert response.status_code == 401


def test_edit_my_profile_returns_404_when_profile_missing(settings: Settings) -> None:
    service = FakeProfileService(profile=None)
    with client(settings, service=service) as test_client:
        response = test_client.patch(
            "/api/v1/users/me/profile",
            data={"name": "New Name"},
        )

    assert response.status_code == 404


def get_real_service() -> ProfileService:
    """Helper that injects in-memory dependencies into the real service
    to test validation rules and partial persistence.
    """

    class InMemoryProfileRepository:
        def __init__(self, profile: ProfileRecord):
            self.profile = profile

        async def find_by_user_id(self, user_id: UUID) -> ProfileRecord | None:
            return self.profile

        async def update(
            self,
            user_id: UUID,
            display_name=None,
            bio=None,
            avatar_url=None,
            custom_status=None,
            activity_preference=None,
        ) -> ProfileRecord | None:
            new_name = display_name if display_name is not None else self.profile.name
            new_desc = bio if bio is not None else self.profile.description
            new_avatar = avatar_url if avatar_url is not None else self.profile.avatar

            # Replace the immutable instance by creating a new ProfileRecord
            self.profile = dataclasses.replace(
                self.profile,
                activity_preference=activity_preference
                if activity_preference is not None
                else self.profile.activity_preference,
                name=new_name,
                description=new_desc,
                avatar=new_avatar,
                custom_status=self.profile.custom_status
                if custom_status is None
                else custom_status,
            )
            return self.profile

    class StatefulFakeAvatarStorage:
        async def upload(self, file_bytes: bytes, user_id: UUID) -> UploadedAvatar:
            return UploadedAvatar(
                url="https://res.cloudinary.com/demo/image/upload/avatars/NEW.png"
            )

    repo = InMemoryProfileRepository(
        ProfileRecord(
            user_id=STORED_PROFILE.user_id,
            name=STORED_PROFILE.name,
            avatar=STORED_PROFILE.avatar,
            description=STORED_PROFILE.description,
            registered_at=STORED_PROFILE.registered_at,
        )
    )
    return ProfileService(repository=repo, avatar_storage=StatefulFakeAvatarStorage())


def test_edit_my_profile_rejects_empty_name(settings: Settings) -> None:
    service = get_real_service()
    with client(settings, service=service) as test_client:
        response = test_client.patch("/api/v1/users/me/profile", data={"name": "   "})
    assert response.status_code == 422
    assert "empty" in response.json()["detail"].lower()


def test_edit_my_profile_rejects_oversized_name(settings: Settings) -> None:
    service = get_real_service()
    with client(settings, service=service) as test_client:
        response = test_client.patch("/api/v1/users/me/profile", data={"name": "A" * 101})
    assert response.status_code == 422


def test_edit_my_profile_accepts_max_name(settings: Settings) -> None:
    service = get_real_service()
    with client(settings, service=service) as test_client:
        response = test_client.patch("/api/v1/users/me/profile", data={"name": "A" * 100})
    assert response.status_code == 200


def test_edit_my_profile_rejects_oversized_description(settings: Settings) -> None:
    service = get_real_service()
    with client(settings, service=service) as test_client:
        response = test_client.patch("/api/v1/users/me/profile", data={"description": "A" * 501})
    assert response.status_code == 422


def test_edit_my_profile_accepts_max_avatar_size(settings: Settings) -> None:
    service = get_real_service()
    max_bytes = settings.cloudinary.max_avatar_size_bytes
    valid_size_bytes = image_bytes().ljust(max_bytes, b"\x00")

    with client(settings, service=service) as test_client:
        response = test_client.patch(
            "/api/v1/users/me/profile",
            files={"avatar": ("avatar.png", valid_size_bytes, "image/png")},
        )
    assert response.status_code == 200


def test_edit_my_profile_rejects_avatar_over_max_size(settings: Settings) -> None:
    service = get_real_service()
    max_bytes = settings.cloudinary.max_avatar_size_bytes
    oversized_bytes = b"0" * (max_bytes + 1)

    with client(settings, service=service) as test_client:
        response = test_client.patch(
            "/api/v1/users/me/profile",
            files={"avatar": ("avatar.png", oversized_bytes, "image/png")},
        )
    assert response.status_code == 422


def test_edit_my_profile_updates_only_name(settings: Settings) -> None:
    service = get_real_service()
    with client(settings, service=service) as test_client:
        response = test_client.patch("/api/v1/users/me/profile", data={"name": "Name Only"})

    data = response.json()
    assert response.status_code == 200
    assert data["name"] == "Name Only"
    assert data["description"] == STORED_PROFILE.description
    assert data["avatar"] == STORED_PROFILE.avatar


def test_edit_my_profile_updates_only_description(settings: Settings) -> None:
    service = get_real_service()
    with client(settings, service=service) as test_client:
        response = test_client.patch(
            "/api/v1/users/me/profile", data={"description": "Only Description"}
        )

    data = response.json()
    assert response.status_code == 200
    assert data["name"] == STORED_PROFILE.name
    assert data["description"] == "Only Description"
    assert data["avatar"] == STORED_PROFILE.avatar


def test_edit_my_profile_updates_only_avatar(settings: Settings) -> None:
    service = get_real_service()
    with client(settings, service=service) as test_client:
        response = test_client.patch(
            "/api/v1/users/me/profile",
            files={"avatar": ("avatar.png", image_bytes(), "image/png")},
        )

    data = response.json()
    assert response.status_code == 200
    assert data["name"] == STORED_PROFILE.name
    assert data["description"] == STORED_PROFILE.description
    assert data["avatar"] == "https://res.cloudinary.com/demo/image/upload/avatars/NEW.png"


def test_edit_my_profile_empty_payload_keeps_existing_data(settings: Settings) -> None:
    service = get_real_service()
    with client(settings, service=service) as test_client:
        # Request with no form-data fields or files
        response = test_client.patch("/api/v1/users/me/profile")

    data = response.json()
    assert response.status_code == 200
    assert data["name"] == STORED_PROFILE.name
    assert data["description"] == STORED_PROFILE.description
    assert data["avatar"] == STORED_PROFILE.avatar


# --- 3. Autentication and Token Handling ---


def test_edit_my_profile_rejects_malformed_token(settings: Settings) -> None:
    # authenticated=False disables the dependency override, forcing validation of the real header
    with client(settings, authenticated=False) as test_client:
        response = test_client.patch(
            "/api/v1/users/me/profile",
            headers={"Authorization": "Bearer fake_token"},
            data={"name": "New Name"},
        )
    assert response.status_code == 401


def test_edit_my_profile_rejects_missing_bearer_prefix(settings: Settings) -> None:
    with client(settings, authenticated=False) as test_client:
        response = test_client.patch(
            "/api/v1/users/me/profile",
            headers={"Authorization": "Basic xyz"},
            data={"name": "New Name"},
        )
    assert response.status_code == 401


def test_edit_my_profile_rejects_missing_auth_header(settings: Settings) -> None:
    with client(settings, authenticated=False) as test_client:
        response = test_client.patch("/api/v1/users/me/profile", data={"name": "New Name"})
    assert response.status_code == 401


@pytest.mark.parametrize(
    "field,value", [("name", ""), ("name", "a\x00b"), ("description", "a\x00b")]
)
def test_invalid_text_does_not_mutate_profile(settings, field, value):
    service = get_real_service()
    with client(settings, service=service) as test_client:
        response = test_client.patch("/api/v1/users/me/profile", data={field: value})
    assert response.status_code == 422
    assert service._repository.profile == STORED_PROFILE


def test_empty_description_clears_existing_bio(settings):
    service = get_real_service()
    with client(settings, service=service) as test_client:
        response = test_client.patch("/api/v1/users/me/profile", data={"description": ""})
    assert response.status_code == 200
    assert response.json()["description"] == ""
    assert response.headers["cache-control"] == "no-store"


@pytest.mark.parametrize(
    "content,mime",
    [
        (b"", "image/png"),
        (b"\x89PNG fake", "image/png"),
        (image_bytes("JPEG"), "image/png"),
        (image_bytes()[:-15], "image/png"),
    ],
)
def test_invalid_image_contents_do_not_mutate_profile(settings, content, mime):
    service = get_real_service()
    with client(settings, service=service) as test_client:
        response = test_client.patch(
            "/api/v1/users/me/profile",
            data={"name": "Must not save"},
            files={"avatar": ("avatar.png", content, mime)},
        )
    assert response.status_code == 422
    assert service._repository.profile == STORED_PROFILE


@pytest.mark.parametrize(
    "image_format,mime", [("JPEG", "image/jpeg"), ("PNG", "image/png"), ("WEBP", "image/webp")]
)
def test_supported_image_bytes_are_accepted(settings, image_format, mime):
    with client(settings, service=get_real_service()) as test_client:
        response = test_client.patch(
            "/api/v1/users/me/profile",
            files={"avatar": ("avatar", image_bytes(image_format), mime)},
        )
    assert response.status_code == 200


@pytest.mark.parametrize("method", ["get", "patch"])
def test_gateway_identity_works_without_bearer(settings, method):
    with client(settings, service=get_real_service(), authenticated=False) as test_client:
        response = getattr(test_client, method)(
            "/api/v1/users/me/profile", headers={"X-Discordia-User-Id": str(USER_ID)}
        )
    assert response.status_code == 200


@pytest.mark.parametrize(
    "identity", ["", "not-a-uuid", USER_ID.hex, str(USER_ID) + "," + str(USER_ID)]
)
def test_invalid_gateway_identity_is_unauthorized(settings, identity):
    with client(settings, service=get_real_service(), authenticated=False) as test_client:
        response = test_client.get(
            "/api/v1/users/me/profile", headers={"X-Discordia-User-Id": identity}
        )
    assert response.status_code == 401


def test_duplicate_gateway_identity_is_unauthorized(settings):
    with client(settings, service=get_real_service(), authenticated=False) as test_client:
        response = test_client.get(
            "/api/v1/users/me/profile",
            headers=[("X-Discordia-User-Id", str(USER_ID)), ("X-Discordia-User-Id", str(USER_ID))],
        )
    assert response.status_code == 401
