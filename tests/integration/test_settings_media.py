"""Prove atomic media saves across real PostgreSQL and immutable provider I/O.

The private HTTP origin permits deliberate provider pauses/failures. Actual root
locks, committed writers and independent reads establish that the upload gap is
not an authority lease or a transaction spanning external work.
"""

import asyncio
import threading
from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
import pytest_asyncio
from sqlalchemy import delete, select, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import CloudinarySettings
from app.db.session import create_session_factory, get_session
from app.integrations.object_storage import CloudinaryServerIconStorage, LocalCdnServerIconStorage
from app.modules.community import ordering_repository
from app.modules.community.models import Membership, MembershipRole, RolePermission, Server
from app.modules.community.settings import save_settings
from app.modules.community.settings_schemas import ServerSettingsRequest
from tests.integration.test_settings_api import SETTINGS_EVENT, endpoint, identity, snapshot
from tests.server_icon_fixtures import image_bytes, isolated_icon_origin

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture
async def media(invitation_client, invitation_community, runtime_engine):
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        root = await session.get(Server, invitation_community.server_id)
        root.icon_url = "https://images.example.test/old-icon.png"
        root.banner_url = "https://images.example.test/old-banner.png"
    with isolated_icon_origin() as origin:
        app = invitation_client._transport.app
        app.state.server_icon_storage = LocalCdnServerIconStorage(
            origin.base_url + "/upload", origin.base_url + "/server-icons", origin.credential
        )
        yield SimpleNamespace(
            client=invitation_client,
            community=invitation_community,
            factory=factory,
            origin=origin,
            app=app,
        )


async def replace_images(media, *, actor=None, revision="1", **fields):
    return await media.client.patch(
        endpoint(media.community),
        headers=identity(actor or media.community.owner),
        data={
            "settings_version": revision,
            "name": "All saved together",
            "icon_action": "replace",
            "banner_action": "replace",
            **fields,
        },
        files={
            "icon": ("icon.png", image_bytes(), "image/png"),
            "banner": ("banner.png", image_bytes(size=(1200, 400)), "image/png"),
        },
    )


def settings_events(state):
    return [row for row in state["events"] if row[1] == SETTINGS_EVENT]


async def test_all_fields_commit_once_and_another_member_reads_them(media):
    c = media.community
    before = await snapshot(media.factory, c.server_id)
    response = await replace_images(media)
    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "no-store"
    saved = response.json()
    assert saved["settings_version"] == "2"
    assert saved["name"] == "All saved together"
    assert saved["icon_url"] != saved["banner_url"]
    assert [call[2] for call in media.origin.requests] == [
        image_bytes(),
        image_bytes(size=(1200, 400)),
    ]
    after = await snapshot(media.factory, c.server_id)
    assert after["access_version"] == before["access_version"]
    assert after["order_version"] == before["order_version"]
    assert len(settings_events(after)) == 1
    assert settings_events(after)[0][3] == {"server_id": str(c.server_id), "settings_version": "2"}
    for path in (f"/api/v1/servers/{c.server_id}", "/api/v1/servers"):
        read = await media.client.get(path, headers=identity(c.peer))
        assert read.status_code == 200
        server = read.json().get("server") or read.json()["servers"][0]
        for field in ("name", "icon_url", "banner_url", "settings_version"):
            assert server[field] == saved[field]


@pytest.mark.parametrize("icon_action", ["keep", "remove", "replace"])
@pytest.mark.parametrize("banner_action", ["keep", "remove", "replace"])
async def test_independent_media_matrix_and_single_change_revision(
    media, icon_action, banner_action
):
    before = await snapshot(media.factory, media.community.server_id)
    files = {
        kind: (
            kind + ".png",
            image_bytes(size=(1200, 400) if kind == "banner" else (2, 2)),
            "image/png",
        )
        for kind, action in (("icon", icon_action), ("banner", banner_action))
        if action == "replace"
    }
    fields = {"settings_version": "1", "icon_action": icon_action, "banner_action": banner_action}
    response = await media.client.patch(
        endpoint(media.community),
        headers=identity(media.community.owner),
        **({"data": fields, "files": files} if files else {"json": fields}),
    )
    assert response.status_code == 200
    result = response.json()
    changed = (icon_action, banner_action) != ("keep", "keep")
    assert result["settings_version"] == ("2" if changed else "1")
    assert len(media.origin.requests) == len(files)
    for kind, action in (("icon", icon_action), ("banner", banner_action)):
        value = result[kind + "_url"]
        if action == "keep":
            assert value == before[kind + "_url"]
        elif action == "remove":
            assert value is None
        else:
            assert value.startswith(media.origin.base_url)
    after = await snapshot(media.factory, media.community.server_id)
    assert len(settings_events(after)) == int(changed)
    if not changed:
        assert after == before


async def test_removal_needs_no_provider_and_null_removal_is_checked_noop(media):
    media.app.state.server_icon_storage = None
    fields = {
        "settings_version": "1",
        "name": "Removed together",
        "icon_action": "remove",
        "banner_action": "remove",
    }
    response = await media.client.patch(
        endpoint(media.community), headers=identity(media.community.owner), json=fields
    )
    assert response.status_code == 200
    assert response.json()["icon_url"] is response.json()["banner_url"] is None
    before = await snapshot(media.factory, media.community.server_id)
    fields["settings_version"] = "2"
    assert (
        await media.client.patch(
            endpoint(media.community), headers=identity(media.community.owner), json=fields
        )
    ).status_code == 200
    assert await snapshot(media.factory, media.community.server_id) == before
    fields["settings_version"] = "1"
    assert (
        await media.client.patch(
            endpoint(media.community), headers=identity(media.community.owner), json=fields
        )
    ).status_code == 409
    assert await snapshot(media.factory, media.community.server_id) == before
    assert media.origin.requests == []


@pytest.mark.parametrize("failure", ["first", "second", "unavailable", "unsafe_url"])
async def test_provider_failures_preserve_every_old_field_and_intent(media, monkeypatch, failure):
    before = await snapshot(media.factory, media.community.server_id)
    cloud_upload = None
    if failure == "unavailable":
        media.app.state.server_icon_storage = None
    elif failure == "unsafe_url":
        cloud_upload = Mock(return_value={"secure_url": "https://foreign.example/unsafe.png"})
        monkeypatch.setattr("cloudinary.uploader.upload", cloud_upload)
        media.app.state.server_icon_storage = CloudinaryServerIconStorage(
            CloudinarySettings(
                cloud_name="test-cloud", api_key="test-key", api_secret="test-only-secret"
            )
        )
    else:

        def fail_upload():
            if failure == "first" or len(media.origin.requests) == 2:
                media.origin.status = 500

        media.origin.on_upload = fail_upload
    response = await replace_images(media)
    assert response.status_code == (503 if failure == "unavailable" else 502)
    assert response.json() == {
        "detail": "Server settings uploads are unavailable"
        if failure == "unavailable"
        else "Server settings upload failed"
    }
    assert response.headers["Cache-Control"] == "no-store"
    assert await snapshot(media.factory, media.community.server_id) == before
    assert (
        len(media.origin.requests)
        == {"first": 1, "second": 2, "unavailable": 0, "unsafe_url": 0}[failure]
    )
    assert len(media.origin.objects) == (1 if failure == "second" else 0)
    if cloud_upload is not None:
        cloud_upload.assert_called_once()


@pytest.mark.parametrize(
    "case", ["invalid_banner", "invalid_name", "denied", "outsider", "stale", "exhausted"]
)
async def test_bad_or_unauthorized_commands_do_no_provider_work(media, case):
    c = media.community
    if case == "exhausted":
        async with media.factory.begin() as session:
            root = await session.get(Server, c.server_id)
            root.settings_version = 2**63 - 1
    before = await snapshot(media.factory, c.server_id)
    actor = c.unprivileged if case == "denied" else c.peer if case == "outsider" else c.owner
    if case == "outsider":
        from uuid import uuid4

        actor = uuid4()
    response = await media.client.patch(
        endpoint(c),
        headers=identity(actor),
        data={
            "settings_version": "9" if case == "stale" else str(before["settings_version"]),
            "name": " " if case == "invalid_name" else "Must not save",
            "icon_action": "replace",
            "banner_action": "replace",
        },
        files={
            "icon": ("icon.png", image_bytes(), "image/png"),
            "banner": (
                "banner.png",
                image_bytes(size=(1200, 1200) if case == "invalid_banner" else (1200, 400)),
                "image/png",
            ),
        },
    )
    assert (
        response.status_code
        == {
            "invalid_banner": 422,
            "invalid_name": 422,
            "denied": 403,
            "outsider": 404,
            "stale": 409,
            "exhausted": 409,
        }[case]
    )
    assert media.origin.requests == []
    assert await snapshot(media.factory, c.server_id) == before


@pytest.mark.parametrize("failure", ["flush", "commit"])
async def test_post_upload_database_failure_rolls_back_all_metadata(media, runtime_engine, failure):
    before = await snapshot(media.factory, media.community.server_id)

    class FailingSession(AsyncSession):
        async def flush(self, *args, **kwargs):
            await super().flush(*args, **kwargs)
            if failure == "flush":
                raise RuntimeError("test-only final flush failure")

        async def commit(self):
            await self.flush()
            raise RuntimeError("test-only final commit failure")

    factory = async_sessionmaker(runtime_engine, class_=FailingSession, expire_on_commit=False)

    async def failing_session():
        async with factory() as session:
            yield session

    media.app.dependency_overrides[get_session] = failing_session
    with pytest.raises(RuntimeError, match="test-only final"):
        await replace_images(media)
    assert len(media.origin.objects) == 2
    assert await snapshot(media.factory, media.community.server_id) == before


async def transition_during_upload(media, transition, actor):
    """Commit a competing writer through the real server-first fence."""
    c = media.community
    async with media.factory() as holder:
        root = await ordering_repository.lock_active_server(holder, c.server_id)
        if transition == "rename":
            await save_settings(
                holder,
                c.owner,
                c.server_id,
                ServerSettingsRequest(settings_version="1", name="Winner"),
            )
            return
        if transition == "revoke_grant":
            role = await holder.scalar(
                select(MembershipRole.role_id).where(
                    MembershipRole.membership_id == c.memberships[actor]
                )
            )
            await holder.execute(
                delete(RolePermission).where(
                    RolePermission.role_id == role, RolePermission.permission == "administrator"
                )
            )
        elif transition == "remove_assignment":
            await holder.execute(
                delete(MembershipRole).where(MembershipRole.membership_id == c.memberships[actor])
            )
        elif transition in {"owner", "owner_admin"}:
            root.owner_membership_id = c.memberships[c.peer]
        elif transition == "membership":
            await holder.execute(delete(Membership).where(Membership.id == c.memberships[actor]))
        elif transition == "suspend":
            root.suspended_at, root.suspended_by_user_id = datetime.now(UTC), c.owner
        else:
            from app.modules.community.administration import AdministrativeActor
            from app.modules.community.server_deletion import delete_server
            from app.modules.community.server_deletion_repository import (
                SqlAlchemyServerDeletionRepository,
            )

            await delete_server(
                SqlAlchemyServerDeletionRepository(holder),
                AdministrativeActor(user_id=c.owner, is_staff=True),
                c.server_id,
                root.name,
            )
        await holder.commit()


@pytest.mark.parametrize(
    "transition",
    [
        "rename",
        "revoke_grant",
        "remove_assignment",
        "owner",
        "owner_admin",
        "membership",
        "suspend",
        "delete",
    ],
)
async def test_upload_gap_rechecks_fresh_authority_and_revision(media, runtime_engine, transition):
    c = media.community
    actor = (
        c.administrator
        if transition in {"revoke_grant", "remove_assignment", "membership", "owner_admin"}
        else c.owner
    )
    if transition == "owner_admin":
        async with media.factory.begin() as session:
            root = await session.get(Server, c.server_id)
            root.owner_membership_id = c.memberships[c.administrator]
    started, release = threading.Event(), threading.Event()

    def hold_first_upload():
        if len(media.origin.requests) == 1:
            started.set()
            assert release.wait(5), "Upload fixture was never released"

    media.origin.on_upload = hold_first_upload
    task = asyncio.create_task(replace_images(media, actor=actor))
    try:
        assert await asyncio.to_thread(started.wait, 3)
        assert runtime_engine.pool.checkedout() == 0
        # With the provider waiting, a separate transaction acquires the root
        # without waiting; PostgreSQL has no lingering pre-upload transaction.
        async with media.factory() as probe:
            assert (
                await probe.scalar(
                    text(
                        "SELECT count(*) FROM pg_stat_activity "
                        "WHERE datname=current_database() AND state='idle in transaction'"
                    )
                )
                == 0
            )
        await asyncio.wait_for(transition_during_upload(media, transition, actor), 1)
        after_writer = await snapshot(media.factory, c.server_id)
        release.set()
        response = await asyncio.wait_for(task, 5)
        expected = (
            200
            if transition == "owner_admin"
            else 409
            if transition == "rename"
            else 403
            if transition in {"revoke_grant", "remove_assignment", "owner"}
            else 404
        )
        assert response.status_code == expected
        after = await snapshot(media.factory, c.server_id)
        if transition == "owner_admin":
            assert after["owner_membership_id"] == after_writer["owner_membership_id"]
            assert after["settings_version"] == 2
        else:
            assert after == after_writer
        if transition == "delete":
            assert after["icon_url"] is after["banner_url"] is None
            assert after["memberships"] == []
    finally:
        release.set()
        if not task.done():
            task.cancel()
        await asyncio.gather(task, return_exceptions=True)


async def test_equal_byte_replacements_create_new_urls_and_each_advance_once(media):
    first = await replace_images(media)
    second = await replace_images(media, revision="2")
    assert first.status_code == second.status_code == 200
    assert first.json()["icon_url"] != second.json()["icon_url"]
    assert first.json()["banner_url"] != second.json()["banner_url"]
    after = await snapshot(media.factory, media.community.server_id)
    assert after["settings_version"] == 3
    assert len(settings_events(after)) == 2


async def test_cancellation_during_upload_cannot_start_final_transaction(media):
    started, release, finished = threading.Event(), threading.Event(), threading.Event()
    before = await snapshot(media.factory, media.community.server_id)

    def hold_upload():
        started.set()
        assert release.wait(5)
        finished.set()

    media.origin.on_upload = hold_upload
    task = asyncio.create_task(replace_images(media))
    try:
        assert await asyncio.to_thread(started.wait, 3)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert await snapshot(media.factory, media.community.server_id) == before
        assert len(media.origin.requests) == 1
    finally:
        release.set()
        await asyncio.to_thread(finished.wait, 3)
        await asyncio.gather(task, return_exceptions=True)
    assert await snapshot(media.factory, media.community.server_id) == before


async def test_two_replacement_saves_from_same_revision_have_one_winner(media):
    both_started, release = threading.Event(), threading.Event()

    def hold_icons():
        count = len(media.origin.requests)
        if count == 2:
            both_started.set()
        if count <= 2:
            assert release.wait(5)

    media.origin.on_upload = hold_icons
    tasks = [asyncio.create_task(replace_images(media)) for _ in range(2)]
    try:
        assert await asyncio.to_thread(both_started.wait, 3)
        release.set()
        results = await asyncio.wait_for(asyncio.gather(*tasks), 5)
        assert sorted(response.status_code for response in results) == [200, 409]
        after = await snapshot(media.factory, media.community.server_id)
        assert after["settings_version"] == 2
        assert len(settings_events(after)) == 1
        assert len(media.origin.objects) == 4
    finally:
        release.set()
        for task in tasks:
            if not task.done():
                task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)


async def test_maximum_revision_null_removal_is_noop_without_storage(media):
    async with media.factory.begin() as session:
        root = await session.get(Server, media.community.server_id)
        root.settings_version = 2**63 - 1
        root.icon_url = root.banner_url = None
    before = await snapshot(media.factory, media.community.server_id)
    media.app.state.server_icon_storage = None
    response = await media.client.patch(
        endpoint(media.community),
        headers=identity(media.community.owner),
        json={
            "settings_version": str(2**63 - 1),
            "icon_action": "remove",
            "banner_action": "remove",
        },
    )
    assert response.status_code == 200
    assert await snapshot(media.factory, media.community.server_id) == before
    assert media.origin.requests == []
