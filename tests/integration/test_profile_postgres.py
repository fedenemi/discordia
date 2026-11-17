import asyncio
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, insert, select, update
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker

from app.core.factory import create_app
from app.integrations.object_storage.ports import AvatarStorage, AvatarUploadError, UploadedAvatar
from app.modules.identity.models import IdentityOutbox, Profile, User
from app.modules.profile.contracts import ProfileSummary
from app.modules.profile.repository import ProfileRepository
from app.modules.profile.service import ProfileNotFoundError, ProfileService
from tests.conftest import IntegrationDatabase


class FailingAvatarStorage(AvatarStorage):
    """Simulates a failure in the object storage provider to verify
    database rollback in PostgreSQL without issuing network requests or spending credits.
    """

    async def upload(self, file_bytes: bytes, user_id: UUID) -> UploadedAvatar:
        raise AvatarUploadError("Simulated storage provider failure")


class DummyAvatarStorage(AvatarStorage):
    """Simulates a successful upload by returning a fake CDN URL."""

    async def upload(self, file_bytes: bytes, user_id: UUID) -> UploadedAvatar:
        return UploadedAvatar(
            url=f"https://res.cloudinary.com/demo/image/upload/avatars/{user_id}.png"
        )


def _profile_service(
    engine: AsyncEngine, avatar_storage: AvatarStorage | None = None
) -> ProfileService:
    session_factory = async_sessionmaker(engine, expire_on_commit=False)
    repository = ProfileRepository(session_factory)
    storage = avatar_storage or DummyAvatarStorage()
    return ProfileService(repository=repository, avatar_storage=storage)


async def _seed_user_and_profile(
    engine: AsyncEngine,
    user_id: UUID,
    name: str = "Ada Lovelace",
    description: str = "Initial description",
    avatar_url: str = "https://res.cloudinary.com/demo/image/upload/avatars/original.png",
) -> None:
    async with engine.begin() as connection:
        await connection.execute(
            insert(User).values(
                id=user_id,
                email=f"{user_id}@example.com",
                password_hash="$argon2id$v=19$m=65536,t=3,p=4$dummyhash",
                status="active",
            )
        )
        await connection.execute(
            insert(Profile).values(
                user_id=user_id,
                display_name=name,
                bio=description,
                avatar_url=avatar_url,
                version=1,
            )
        )


async def _cleanup_user_and_profile(engine: AsyncEngine, user_id: UUID) -> None:
    async with engine.begin() as connection:
        # Profile edits leave a live cue that references the account.
        await connection.execute(delete(IdentityOutbox).where(IdentityOutbox.user_id == user_id))
        await connection.execute(delete(Profile).where(Profile.user_id == user_id))
        await connection.execute(delete(User).where(User.id == user_id))


@pytest.mark.integration
async def test_public_profile_reads_current_minimal_data_and_hides_suspended_accounts(
    runtime_engine,
):
    target = uuid4()
    await _seed_user_and_profile(runtime_engine, target)
    service = _profile_service(runtime_engine)
    try:
        public = await service.get_public_profile(target)
        assert vars(public) == {
            "user_id": target,
            "name": "Ada Lovelace",
            "avatar": "https://res.cloudinary.com/demo/image/upload/avatars/original.png",
            "description": "Initial description",
        }
        await service.edit_my_profile(
            target, name="Current name", description="Current bio", avatar_bytes=None
        )
        assert (await service.get_public_profile(target)).description == "Current bio"
        assert (await service.get_public_profile(target)).name == "Current name"
        async with runtime_engine.begin() as connection:
            await connection.execute(
                update(User).where(User.id == target).values(status="suspended")
            )
        with pytest.raises(ProfileNotFoundError):
            await service.get_public_profile(target)
        with pytest.raises(ProfileNotFoundError):
            await service.get_public_profile(uuid4())
    finally:
        await _cleanup_user_and_profile(runtime_engine, target)


# --- 1. Real Persistence and Consistency in PostgreSQL ---


@pytest.mark.integration
async def test_profile_update_persists_changes_in_postgres(runtime_engine: AsyncEngine) -> None:
    user_id = uuid4()
    await _seed_user_and_profile(runtime_engine, user_id)
    service = _profile_service(runtime_engine)

    try:
        updated = await service.edit_my_profile(
            user_id,
            name="  Ada Lovelace Updated  ",
            description="New bio description",
            avatar_bytes=None,
        )

        async with runtime_engine.connect() as connection:
            stored = (
                await connection.execute(
                    select(
                        Profile.display_name,
                        Profile.bio,
                        Profile.avatar_url,
                        Profile.version,
                    ).where(Profile.user_id == user_id)
                )
            ).one()

        assert stored.display_name == "Ada Lovelace Updated"  # Applied string trimming
        assert stored.bio == "New bio description"
        assert (
            stored.avatar_url == "https://res.cloudinary.com/demo/image/upload/avatars/original.png"
        )  # Preserved original avatar
        assert stored.version == 2
        assert updated.name == "Ada Lovelace Updated"
    finally:
        await _cleanup_user_and_profile(runtime_engine, user_id)


@pytest.mark.integration
async def test_profile_partial_update_preserves_unmodified_fields(
    runtime_engine: AsyncEngine,
) -> None:
    user_id = uuid4()
    await _seed_user_and_profile(
        runtime_engine,
        user_id,
        name="Original Name",
        description="Original Bio",
        avatar_url="https://res.cloudinary.com/demo/original.png",
    )
    service = _profile_service(runtime_engine)

    try:
        # PATCH request: update description only
        await service.edit_my_profile(
            user_id,
            name=None,
            description="Updated Bio Only",
            avatar_bytes=None,
        )

        async with runtime_engine.connect() as connection:
            stored = (
                await connection.execute(
                    select(
                        Profile.display_name, Profile.bio, Profile.avatar_url, Profile.version
                    ).where(Profile.user_id == user_id)
                )
            ).one()

        assert stored.display_name == "Original Name"
        assert stored.bio == "Updated Bio Only"
        assert stored.avatar_url == "https://res.cloudinary.com/demo/original.png"
        assert stored.version == 2
    finally:
        await _cleanup_user_and_profile(runtime_engine, user_id)


# --- 2. Atomicity and Failure Rollback (Zero Credit Consumption) ---


@pytest.mark.integration
async def test_avatar_upload_failure_rolls_back_profile_changes(
    runtime_engine: AsyncEngine,
) -> None:
    user_id = uuid4()
    await _seed_user_and_profile(
        runtime_engine,
        user_id,
        name="Original Name",
        description="Original Bio",
        avatar_url="https://res.cloudinary.com/demo/original.png",
    )
    # Injecting the failing avatar storage adapter
    service = _profile_service(runtime_engine, avatar_storage=FailingAvatarStorage())

    try:
        with pytest.raises(AvatarUploadError):
            await service.edit_my_profile(
                user_id,
                name="Should Not Be Persisted",
                description="New Description That Fails",
                avatar_bytes=b"\x89PNG fake image bytes",
            )

        # Database verification: fields must remain untouched
        async with runtime_engine.connect() as connection:
            stored = (
                await connection.execute(
                    select(
                        Profile.display_name, Profile.bio, Profile.avatar_url, Profile.version
                    ).where(Profile.user_id == user_id)
                )
            ).one()

        assert stored.display_name == "Original Name"
        assert stored.bio == "Original Bio"
        assert stored.avatar_url == "https://res.cloudinary.com/demo/original.png"
        assert stored.version == 1
    finally:
        await _cleanup_user_and_profile(runtime_engine, user_id)


# --- 3. Concurrency and Row Locking ---


@pytest.mark.integration
async def test_concurrent_profile_updates_handled_cleanly(runtime_engine: AsyncEngine) -> None:
    user_id = uuid4()
    await _seed_user_and_profile(runtime_engine, user_id)
    service = _profile_service(runtime_engine)

    async def update_name(new_name: str):
        return await service.edit_my_profile(
            user_id, name=new_name, description=None, avatar_bytes=None
        )

    try:
        # Executing two concurrent profile edits on the same row
        results = await asyncio.gather(
            update_name("Concurrent Name A"),
            update_name("Concurrent Name B"),
            return_exceptions=True,
        )

        # Ensure neither task raised an unhandled exception
        assert all(not isinstance(r, Exception) for r in results)

        async with runtime_engine.connect() as connection:
            stored = (
                await connection.execute(
                    select(Profile.display_name, Profile.version).where(Profile.user_id == user_id)
                )
            ).one()

        # Must have applied one of the writes atomically while bumping the version column
        assert stored.display_name in ("Concurrent Name A", "Concurrent Name B")
        assert stored.version == 3
        assert {result.name for result in results} == {"Concurrent Name A", "Concurrent Name B"}
    finally:
        await _cleanup_user_and_profile(runtime_engine, user_id)


# --- 4. Full End-to-End HTTP Cycle ---


@pytest.mark.integration
async def test_real_http_patch_profile_commits_to_postgres(
    integration_database: IntegrationDatabase,
    runtime_engine: AsyncEngine,
) -> None:
    user_id = uuid4()
    await _seed_user_and_profile(runtime_engine, user_id)

    # Wire up real FastAPI application instance connected to test PostgreSQL
    application = create_app(integration_database.runtime)

    try:
        with TestClient(application) as client:
            response = client.patch(
                "/api/v1/users/me/profile",
                data={"name": "HTTP Updated Name", "description": "HTTP Updated Description"},
                headers={"X-Discordia-User-Id": str(user_id)},
            )

        assert response.status_code == 200
        assert response.json()["name"] == "HTTP Updated Name"
        assert response.json()["description"] == "HTTP Updated Description"

        # Direct SQL assertions against PostgreSQL
        async with runtime_engine.connect() as connection:
            stored = (
                await connection.execute(
                    select(Profile.display_name, Profile.bio).where(Profile.user_id == user_id)
                )
            ).one()

        assert stored.display_name == "HTTP Updated Name"
        assert stored.bio == "HTTP Updated Description"
    finally:
        await _cleanup_user_and_profile(runtime_engine, user_id)


@pytest.mark.integration
async def test_noop_does_not_increment_version(runtime_engine):
    user_id = uuid4()
    await _seed_user_and_profile(runtime_engine, user_id)
    try:
        await _profile_service(runtime_engine).edit_my_profile(
            user_id, name=None, description=None, avatar_bytes=None
        )
        async with runtime_engine.connect() as connection:
            version = await connection.scalar(
                select(Profile.version).where(Profile.user_id == user_id)
            )
        assert version == 1
    finally:
        await _cleanup_user_and_profile(runtime_engine, user_id)


@pytest.mark.integration
async def test_disjoint_concurrent_updates_preserve_both_fields(runtime_engine):
    user_id = uuid4()
    await _seed_user_and_profile(runtime_engine, user_id)
    service = _profile_service(runtime_engine)
    try:
        await asyncio.gather(
            service.edit_my_profile(user_id, name="New Name", description=None, avatar_bytes=None),
            service.edit_my_profile(user_id, name=None, description="New Bio", avatar_bytes=None),
        )
        profile = await service.get_my_profile(user_id)
        assert profile.name == "New Name"
        assert profile.description == "New Bio"
    finally:
        await _cleanup_user_and_profile(runtime_engine, user_id)


@pytest.mark.integration
async def test_name_lookup_returns_current_minimal_profiles(runtime_engine):
    first, second, unknown = uuid4(), uuid4(), uuid4()
    await _seed_user_and_profile(runtime_engine, first, name="Original")
    await _seed_user_and_profile(runtime_engine, second, name="Other")
    service = _profile_service(runtime_engine)
    try:
        assert await service.get_profile_names([second, unknown, first, second]) == {
            second: ProfileSummary(
                second, "Other", "https://res.cloudinary.com/demo/image/upload/avatars/original.png"
            ),
            first: ProfileSummary(
                first,
                "Original",
                "https://res.cloudinary.com/demo/image/upload/avatars/original.png",
            ),
        }
        await service.edit_my_profile(first, name="Renamed", description=None, avatar_bytes=None)
        assert await service.get_profile_names([first]) == {
            first: ProfileSummary(
                first,
                "Renamed",
                "https://res.cloudinary.com/demo/image/upload/avatars/original.png",
            )
        }
        await service.edit_my_profile(first, name=None, description=None, avatar_bytes=b"fixture")
        assert (await service.get_profile_names([first]))[first].avatar.endswith(f"/{first}.png")
        async with runtime_engine.begin() as connection:
            await connection.execute(
                update(Profile).where(Profile.user_id == first).values(avatar_url=None)
            )
        assert (await service.get_profile_names([first]))[first].avatar is None
        assert await service.get_profile_names([unknown]) == {}
    finally:
        await _cleanup_user_and_profile(runtime_engine, first)
        await _cleanup_user_and_profile(runtime_engine, second)


@pytest.mark.integration
async def test_custom_status_persistence_visibility_clear_and_concurrent_edit(runtime_engine):
    user_id = uuid4()
    await _seed_user_and_profile(runtime_engine, user_id)
    service = _profile_service(runtime_engine)
    try:
        assert (await service.get_my_profile(user_id)).custom_status == ""
        await asyncio.gather(
            service.edit_my_profile(
                user_id, name=None, description=None, avatar_bytes=None, custom_status="😀" * 64
            ),
            service.edit_my_profile(
                user_id, name=None, description="Changed bio", avatar_bytes=None
            ),
        )
        profile = await service.get_my_profile(user_id)
        assert profile.custom_status == "😀" * 64
        assert profile.description == "Changed bio"
        assert (await service.get_profile_names([user_id]))[user_id].custom_status == "😀" * 64
        await service.edit_my_profile(
            user_id, name=None, description=None, avatar_bytes=None, custom_status=""
        )
        assert (await service.get_profile_names([user_id]))[user_id].custom_status == ""
    finally:
        await _cleanup_user_and_profile(runtime_engine, user_id)
