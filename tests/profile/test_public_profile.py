"""DIS-24: authenticated public data is distinct from own-profile/private state."""

from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient

from app.core.factory import create_app
from app.modules.profile.contracts import (
    ProfileReadUnavailableError,
    PublicProfileCandidate,
    PublicProfileRecord,
)
from app.modules.profile.router import get_profile_service
from app.modules.profile.service import ProfileNotFoundError, ProfileService


def candidate(user_id, status="active"):
    return PublicProfileCandidate(
        user_id=user_id,
        name="Ada",
        avatar="https://images.example.test/ada.png",
        description="Public biography",
        account_status=status,
    )


def public_client(settings, record):
    repository = AsyncMock()
    repository.find_public_profile.return_value = record
    storage = AsyncMock()
    service = ProfileService(repository, storage)
    app = create_app(settings)
    app.dependency_overrides[get_profile_service] = lambda: service
    return TestClient(app), repository, storage


async def test_public_service_returns_only_public_data_and_never_uploads_or_writes():
    target = uuid4()
    repository, storage = AsyncMock(), AsyncMock()
    repository.find_public_profile.return_value = candidate(target)
    value = await ProfileService(repository, storage).get_public_profile(target)
    assert value == PublicProfileRecord(
        target, "Ada", "https://images.example.test/ada.png", "Public biography"
    )
    assert set(vars(value)) == {"user_id", "name", "avatar", "description"}
    repository.find_public_profile.assert_awaited_once_with(target)
    repository.find_by_user_id.assert_not_awaited()
    repository.update.assert_not_awaited()
    storage.upload.assert_not_awaited()


@pytest.mark.parametrize("status", [None, "suspended", "unrecognized"])
async def test_only_a_current_active_candidate_is_available(status):
    repository = AsyncMock()
    repository.find_public_profile.return_value = (
        None if status is None else candidate(uuid4(), status)
    )
    with pytest.raises(ProfileNotFoundError):
        await ProfileService(repository, AsyncMock()).get_public_profile(uuid4())


def test_authenticated_cross_account_http_has_an_exact_public_allowlist(settings):
    target, viewer = uuid4(), uuid4()
    client, repository, storage = public_client(settings, candidate(target))
    with client:
        response = client.get(
            f"/api/v1/users/{target}/profile", headers={"X-Discordia-User-Id": str(viewer)}
        )
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == {
        "user_id": str(target),
        "name": "Ada",
        "avatar": "https://images.example.test/ada.png",
        "description": "Public biography",
    }
    repository.find_public_profile.assert_awaited_once_with(target)
    storage.upload.assert_not_awaited()


def test_suspended_and_unknown_targets_are_indistinguishable(settings):
    target, viewer = uuid4(), str(uuid4())
    bodies = []
    for record in (None, candidate(target, "suspended")):
        client, _, _ = public_client(settings, record)
        with client:
            response = client.get(
                f"/api/v1/users/{target}/profile", headers={"X-Discordia-User-Id": viewer}
            )
        assert response.status_code == 404
        assert response.headers["cache-control"] == "no-store"
        bodies.append(response.json())
    assert bodies[0] == bodies[1]
    assert "suspended" not in str(bodies)


@pytest.mark.parametrize("identity", [None, "invalid", "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA"])
def test_public_profile_requires_the_existing_canonical_trusted_identity(settings, identity):
    client, repository, _ = public_client(settings, candidate(uuid4()))
    headers = {} if identity is None else {"X-Discordia-User-Id": identity}
    with client:
        response = client.get(f"/api/v1/users/{uuid4()}/profile", headers=headers)
    assert response.status_code == 401
    assert response.headers["cache-control"] == "no-store"
    repository.find_public_profile.assert_not_awaited()


def test_bad_target_is_safe_and_does_not_query(settings):
    client, repository, _ = public_client(settings, None)
    with client:
        response = client.get(
            "/api/v1/users/not-a-user/profile",
            headers={"X-Discordia-User-Id": str(UUID("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"))},
        )
    assert response.status_code == 422
    assert response.headers["cache-control"] == "no-store"
    repository.find_public_profile.assert_not_awaited()


def test_projection_outage_is_safe_and_distinct_from_an_unavailable_target(settings):
    client, repository, _ = public_client(settings, None)
    repository.find_public_profile.side_effect = ProfileReadUnavailableError(
        "private backend detail"
    )
    with client:
        response = client.get(
            f"/api/v1/users/{uuid4()}/profile", headers={"X-Discordia-User-Id": str(uuid4())}
        )
    assert response.status_code == 503
    assert response.headers["cache-control"] == "no-store"
    assert "private backend detail" not in response.text
