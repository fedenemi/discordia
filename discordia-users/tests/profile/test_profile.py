from datetime import UTC, datetime
from uuid import UUID

from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.factory import create_app
from app.modules.profile.repository import ProfileRecord
from app.modules.profile.router import (
    get_authenticated_user_id,
    get_profile_service,
)


class SuccessfulProfileService:
    async def get_my_profile(self, _user_id: UUID) -> ProfileRecord:
        return ProfileRecord(
            user_id=UUID("00000000-0000-4000-8000-000000000001"),
            name="Ada Lovelace",
            avatar="avatar-reference",
            description="Profile description",
            registered_at=datetime(2026, 9, 10, 12, 0, tzinfo=UTC),
        )


def client(settings: Settings) -> TestClient:
    application = create_app(settings)
    application.dependency_overrides[get_profile_service] = lambda: SuccessfulProfileService()
    application.dependency_overrides[get_authenticated_user_id] = lambda: UUID(
        "00000000-0000-4000-8000-000000000001"
    )
    return TestClient(application)


def test_get_my_profile_returns_current_user_profile(settings: Settings) -> None:
    with client(settings) as test_client:
        response = test_client.get("/api/v1/users/me/profile")

    assert response.status_code == 200
    assert response.json() == {
        "name": "Ada Lovelace",
        "custom_status": "",
        "activity_preference": "automatic",
        "avatar": "avatar-reference",
        "description": "Profile description",
        "registered_at": "2026-09-10T12:00:00Z",
    }
