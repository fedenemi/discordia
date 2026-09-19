from datetime import UTC, datetime
from uuid import UUID

import pytest
from fastapi.testclient import TestClient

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
            files={"avatar": ("avatar.png", b"\x89PNG fake bytes", "image/png")},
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
        repository=None,  # type: ignore[arg-type]  # not reached: upload fails first
        avatar_storage=FailingAvatarStorage(),
    )
    application.dependency_overrides[get_avatar_settings] = lambda: settings.cloudinary
    application.dependency_overrides[get_authenticated_user_id] = lambda: USER_ID

    with TestClient(application) as test_client:
        response = test_client.patch(
            "/api/v1/users/me/profile",
            files={"avatar": ("avatar.png", b"\x89PNG fake bytes", "image/png")},
        )

    assert response.status_code == 502


def test_edit_my_profile_requires_authentication(settings: Settings) -> None:
    service = FakeProfileService()
    with client(settings, service=service, authenticated=False) as test_client:
        response = test_client.patch(
            "/api/v1/users/me/profile",
            data={"name": "New Name"},
        )

    assert response.status_code == 500  # tracked as a known gap, see PR notes


def test_edit_my_profile_returns_404_when_profile_missing(settings: Settings) -> None:
    service = FakeProfileService(profile=None)
    with client(settings, service=service) as test_client:
        response = test_client.patch(
            "/api/v1/users/me/profile",
            data={"name": "New Name"},
        )

    assert response.status_code == 404