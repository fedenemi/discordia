"""Server icon transactions against the guarded PostgreSQL test database and HTTP stub."""

import asyncio
from contextlib import asynccontextmanager
from uuid import UUID, uuid4

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select

from app.core.config import Settings
from app.core.factory import create_app
from app.db.session import create_session_factory
from app.modules.community import repository
from app.modules.community.models import (
    Channel,
    CommunityOutbox,
    Membership,
    MembershipRole,
    Role,
    RolePermission,
    Server,
)
from tests.server_icon_fixtures import (
    configure_icon_origin,
    image_bytes,
    isolated_icon_origin,
)

pytestmark = pytest.mark.integration


@pytest.fixture(autouse=True)
async def cleanup_icon_communities(runtime_engine, fixture_community_cleanup):
    """Register only this test's committed roots for the shared owned-graph cleanup.

    Icon tests intentionally inspect committed bootstrap rows after their clients
    close. Cleanup must follow those assertions so later migration tests have no
    post-rollout history, without weakening the production rollback guard.
    """
    factory = create_session_factory(runtime_engine)
    async with factory() as session:
        before = set(await session.scalars(select(Server.id)))
    yield
    async with factory() as session:
        after = set(await session.scalars(select(Server.id)))
    fixture_community_cleanup.update(after - before)


@pytest.fixture
def icon_origin(monkeypatch):
    with isolated_icon_origin() as origin:
        configure_icon_origin(monkeypatch, origin)
        yield origin


@asynccontextmanager
async def client_for(database, user_id):
    settings = Settings(_env_file=None, database=database.runtime.database)
    app = create_app(settings)
    async with (
        app.router.lifespan_context(app),
        AsyncClient(
            transport=ASGITransport(app=app, raise_app_exceptions=False),
            base_url="http://test",
            headers={"X-Discordia-User-Id": str(user_id)},
        ) as client,
    ):
        yield client, app


async def create(client, request_id, icon=True):
    if not icon:
        return await client.post(
            "/api/v1/servers", json={"name": "Icon study", "request_id": str(request_id)}
        )
    return await client.post(
        "/api/v1/servers",
        data={"name": "Icon study", "request_id": str(request_id)},
        files={"icon": ("icon.png", image_bytes(), "image/png")},
    )


async def row_counts(engine):
    async with create_session_factory(engine)() as session:
        return {
            model.__tablename__: await session.scalar(select(func.count()).select_from(model))
            for model in (
                Server,
                Membership,
                Role,
                RolePermission,
                MembershipRole,
                Channel,
                CommunityOutbox,
            )
        }


async def assert_bootstrap(engine, user_id, server_id):
    async with create_session_factory(engine)() as session:
        server = await session.get(Server, UUID(server_id))
        membership = await session.get(Membership, server.owner_membership_id)
        assert membership.server_id == server.id and membership.user_id == user_id
        role = await session.get(Role, server.default_role_id)
        assert role.server_id == server.id
        assignment = await session.scalar(
            select(MembershipRole).where(
                MembershipRole.server_id == server.id,
                MembershipRole.membership_id == membership.id,
                MembershipRole.role_id == role.id,
            )
        )
        assert assignment is not None
        permissions = set(
            await session.scalars(
                select(RolePermission.permission).where(RolePermission.role_id == role.id)
            )
        )
        assert permissions == {
            "view_channels",
            "send_messages",
            "connect_voice",
            "speak",
            "create_invites",
        }
        channels = list(
            await session.scalars(select(Channel).where(Channel.server_id == server.id))
        )
        assert {(channel.name, channel.kind) for channel in channels} == {
            ("general", "text"),
            ("general-voice", "voice"),
        }
        events = list(
            await session.scalars(
                select(CommunityOutbox).where(
                    CommunityOutbox.server_id == server.id,
                    CommunityOutbox.event_type != "servers.live_dispatch.v1",
                )
            )
        )
        assert len(events) == 1
        assert events[0].event_type == "servers.membership_changed.v1"
        assert events[0].payload["membership_id"] == str(membership.id)
        assert events[0].payload["user_id"] == str(user_id)
        assert events[0].payload["present"] is True
        assert events[0].access_version == 1


async def test_icon_survives_create_list_detail_and_a_fresh_application(
    runtime_engine,
    integration_database,
    icon_origin,
):
    owner = uuid4()
    async with client_for(integration_database, owner) as (client, app):
        connections_during_upload = []
        icon_origin.on_upload = lambda: connections_during_upload.append(
            app.state.engine.pool.checkedout()
        )
        response = await create(client, uuid4())
        assert response.status_code == 201
        server = response.json()["server"]
        assert server["banner_url"] is None
        assert server["settings_version"] == "1"
        assert connections_during_upload == [0]
        assert server["icon_url"].startswith(icon_origin.base_url + "/server-icons/")
        await assert_bootstrap(runtime_engine, owner, server["id"])
    async with client_for(integration_database, owner) as (fresh, _):
        listed = (await fresh.get("/api/v1/servers")).json()["servers"]
        listed_server = next(item for item in listed if item["id"] == server["id"])
        assert listed_server["icon_url"] == server["icon_url"]
        detail = (await fresh.get(f"/api/v1/servers/{server['id']}")).json()
        assert detail["server"]["icon_url"] == server["icon_url"]


async def test_sequential_replay_returns_stored_icon_without_a_second_upload(
    runtime_engine,
    integration_database,
    icon_origin,
):
    owner, request_id = uuid4(), uuid4()
    async with client_for(integration_database, owner) as (client, _):
        first = await create(client, request_id)
        assert first.status_code == 201
        before = await row_counts(runtime_engine)
        icon_origin.status = 500
        replay = await create(client, request_id)
        assert replay.status_code == 200
        created_body, replay_body = first.json(), replay.json()
        assert replay_body["server"] == created_body["server"]
        assert sorted(replay_body["channels"], key=lambda channel: channel["id"]) == sorted(
            created_body["channels"], key=lambda channel: channel["id"]
        )
        assert len(icon_origin.requests) == 1
        assert await row_counts(runtime_engine) == before


async def test_concurrent_duplicate_requests_replay_one_complete_community(
    runtime_engine,
    integration_database,
    icon_origin,
    monkeypatch,
):
    owner, request_id = uuid4(), uuid4()
    original = repository.find_server_by_creation_request
    both_read, release = asyncio.Event(), asyncio.Event()
    reads = 0

    async def find(session, user_id, rid):
        nonlocal reads
        result = await original(session, user_id, rid)
        if user_id == owner and rid == request_id and result is None:
            reads += 1
            if reads == 2:
                both_read.set()
            await release.wait()
        return result

    monkeypatch.setattr(repository, "find_server_by_creation_request", find)
    async with client_for(integration_database, owner) as (client, _):
        tasks = [asyncio.create_task(create(client, request_id)) for _ in range(2)]
        try:
            await asyncio.wait_for(both_read.wait(), timeout=5)
            release.set()
            results = await asyncio.wait_for(asyncio.gather(*tasks), timeout=10)
        finally:
            release.set()
            for task in tasks:
                if not task.done():
                    task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
        assert sorted(result.status_code for result in results) == [200, 201]
        first_body, second_body = results[0].json(), results[1].json()
        assert first_body["server"] == second_body["server"]
        assert sorted(first_body["channels"], key=lambda channel: channel["id"]) == sorted(
            second_body["channels"], key=lambda channel: channel["id"]
        )
        server_id = first_body["server"]["id"]
        await assert_bootstrap(runtime_engine, owner, server_id)
        async with create_session_factory(runtime_engine)() as session:
            assert (
                await session.scalar(
                    select(func.count())
                    .select_from(Server)
                    .where(
                        Server.created_by_user_id == owner,
                        Server.creation_request_id == request_id,
                    )
                )
                == 1
            )
        # Both contenders may upload: losing immutable objects can be retained.
        paths = [request[0] for request in icon_origin.requests]
        assert len(paths) == len(set(paths))


async def test_provider_failure_creates_no_rows(runtime_engine, integration_database, icon_origin):
    before = await row_counts(runtime_engine)
    icon_origin.status = 500
    async with client_for(integration_database, uuid4()) as (client, _):
        assert (await create(client, uuid4())).status_code == 502
    assert await row_counts(runtime_engine) == before


async def test_commit_failure_rolls_back_every_bootstrap_row_and_does_not_mask_integrity_error(
    runtime_engine,
    integration_database,
    icon_origin,
    monkeypatch,
):
    before = await row_counts(runtime_engine)
    original = repository.create_server_atomically

    async def invalid_owner(*args, **kwargs):
        result = await original(*args, **kwargs)
        # A real deferred FK failure at commit, unrelated to the replay constraint.
        result.server.owner_membership_id = uuid4()
        return result

    monkeypatch.setattr(repository, "create_server_atomically", invalid_owner)
    async with client_for(integration_database, uuid4()) as (client, _):
        response = await create(client, uuid4())
        assert response.status_code == 500
        assert "IntegrityError" not in response.text
    assert await row_counts(runtime_engine) == before
    assert len(icon_origin.objects) == 1


async def test_unconfigured_provider_rejects_image_but_json_still_bootstraps(
    runtime_engine,
    integration_database,
    monkeypatch,
):
    for name in (
        "CLOUDINARY_CLOUD_NAME",
        "CLOUDINARY_API_KEY",
        "CLOUDINARY_API_SECRET",
        "CDN_UPLOAD_URL",
        "CDN_PUBLIC_URL",
        "CDN_UPLOAD_CREDENTIAL",
    ):
        monkeypatch.delenv(name, raising=False)
    before = await row_counts(runtime_engine)
    owner = uuid4()
    async with client_for(integration_database, owner) as (client, _):
        assert (await create(client, uuid4())).status_code == 503
        assert await row_counts(runtime_engine) == before
        response = await create(client, uuid4(), icon=False)
        assert response.status_code == 201
        assert response.json()["server"]["icon_url"] is None
        await assert_bootstrap(runtime_engine, owner, response.json()["server"]["id"])


async def test_legacy_json_icon_url_remains_compatible_without_upload(
    runtime_engine,
    integration_database,
    icon_origin,
):
    owner = uuid4()
    legacy_url = "https://images.example.test/legacy.png"
    async with client_for(integration_database, owner) as (client, _):
        response = await client.post(
            "/api/v1/servers",
            json={
                "name": "Legacy JSON",
                "request_id": str(uuid4()),
                "icon_url": legacy_url,
            },
        )
        assert response.status_code == 201
        assert response.json()["server"]["icon_url"] == legacy_url
        assert icon_origin.requests == []
        await assert_bootstrap(runtime_engine, owner, response.json()["server"]["id"])


async def test_same_request_id_is_scoped_to_each_authenticated_owner(
    runtime_engine,
    integration_database,
    icon_origin,
):
    request_id = uuid4()
    owners = [uuid4(), uuid4()]
    servers = []
    for owner in owners:
        async with client_for(integration_database, owner) as (client, _):
            response = await create(client, request_id)
            assert response.status_code == 201
            servers.append(response.json()["server"])
            await assert_bootstrap(runtime_engine, owner, servers[-1]["id"])
    assert servers[0]["id"] != servers[1]["id"]
    assert servers[0]["icon_url"] != servers[1]["icon_url"]
