"""Verify persisted settings across creation acknowledgements and member reads."""

from datetime import UTC, datetime
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select

from app.db.session import create_session_factory
from app.modules.community.administration import AdministrativeActor
from app.modules.community.models import CommunityOutbox, Membership, Server, ServerDeletion
from app.modules.community.server_deletion import delete_server
from app.modules.community.server_deletion_repository import SqlAlchemyServerDeletionRepository

pytestmark = pytest.mark.integration


@pytest.mark.parametrize("creation", ["json", "legacy-icon", "multipart"])
async def test_creation_and_replay_expose_current_settings_without_changing_navigation(
    runtime_engine, invitation_client, fixture_community_cleanup, creation
):
    owner, member, request_id = uuid4(), uuid4(), uuid4()
    headers = {"X-Discordia-User-Id": str(owner)}
    fields = {"name": "Original settings", "request_id": str(request_id)}
    if creation == "multipart":
        arguments = {"files": {key: (None, value) for key, value in fields.items()}}
    else:
        if creation == "legacy-icon":
            fields["icon_url"] = "https://cdn.example/legacy-icon.png"
        arguments = {"json": fields}

    created = await invitation_client.post("/api/v1/servers", headers=headers, **arguments)
    assert created.status_code == 201
    original = created.json()
    server_id = UUID(original["server"]["id"])
    fixture_community_cleanup.add(server_id)
    assert original["server"]["banner_url"] is None
    assert original["server"]["settings_version"] == "1"
    assert original["server"]["icon_url"] == fields.get("icon_url")
    assert set(original) == {"server", "channels"}
    assert len(original["channels"]) == 2

    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        root = await session.get(Server, server_id)
        root.name = "Current settings"
        root.icon_url = "https://cdn.example/current-icon.png"
        root.banner_url = "https://cdn.example/current-banner.png"
        root.settings_version = 9223372036854775807
        session.add(Membership(server_id=server_id, user_id=member))

    expected = {
        "id": str(server_id),
        "name": "Current settings",
        "icon_url": "https://cdn.example/current-icon.png",
        "banner_url": "https://cdn.example/current-banner.png",
        "settings_version": "9223372036854775807",
        "owner_membership_id": original["server"]["owner_membership_id"],
    }
    for actor in (owner, member):
        actor_headers = {"X-Discordia-User-Id": str(actor)}
        listing = await invitation_client.get("/api/v1/servers?limit=1", headers=actor_headers)
        assert listing.status_code == 200
        assert listing.json() == {"servers": [expected], "next_cursor": None}
        detail = await invitation_client.get(f"/api/v1/servers/{server_id}", headers=actor_headers)
        assert detail.status_code == 200
        assert detail.headers["cache-control"] == "no-store"
        navigation = detail.json()
        assert navigation["server"] == expected
        assert navigation["order_version"] == "1"
        if actor == member:
            # A zero-role member still reads metadata without seeing channel data.
            assert navigation["categories"] == navigation["channels"] == []
        else:
            assert len(navigation["channels"]) == 2

    replayed = await invitation_client.post("/api/v1/servers", headers=headers, **arguments)
    assert replayed.status_code == 200
    replay = replayed.json()
    assert replay["server"] == {**original["server"], **expected}
    assert replay["channels"] == original["channels"]
    async with factory() as session:
        root = await session.get(Server, server_id)
        assert root.access_version == root.order_version == 1
        events = list(
            await session.scalars(
                select(CommunityOutbox).where(
                    CommunityOutbox.server_id == server_id,
                    CommunityOutbox.event_type != "servers.live_dispatch.v1",
                )
            )
        )
        assert len(events) == 1
        assert events[0].event_type == "servers.membership_changed.v1"


async def test_existing_member_reads_include_explicit_null_imagery(
    invitation_client, invitation_community
):
    community = invitation_community
    headers = {"X-Discordia-User-Id": str(community.unprivileged)}
    listing = await invitation_client.get("/api/v1/servers", headers=headers)
    detail = await invitation_client.get(f"/api/v1/servers/{community.server_id}", headers=headers)
    assert listing.status_code == detail.status_code == 200
    for server in (listing.json()["servers"][0], detail.json()["server"]):
        assert server["icon_url"] is None
        assert server["banner_url"] is None
        assert server["settings_version"] == "1"
    assert detail.json()["channels"] == detail.json()["categories"] == []


async def test_terminal_deletion_clears_both_references_and_creation_replay_stays_gone(
    runtime_engine, invitation_client, invitation_community, monkeypatch
):
    community = invitation_community
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        root = await session.get(Server, community.server_id)
        root.icon_url = "https://cdn.example/icon.png"
        root.banner_url = "https://cdn.example/banner.png"
        root.settings_version = 7
        request_id, name = root.creation_request_id, root.name

    # A commit failure must roll back reference clearing and the terminal transition.
    async with factory() as session:
        repository = SqlAlchemyServerDeletionRepository(session)

        async def fail_commit():
            raise RuntimeError("isolated commit failure")

        with monkeypatch.context() as context:
            context.setattr(repository, "commit", fail_commit)
            with pytest.raises(RuntimeError, match="isolated commit failure"):
                await delete_server(
                    repository, AdministrativeActor(uuid4(), True), community.server_id, name
                )

    async with factory() as session:
        root = await session.get(Server, community.server_id)
        assert root.icon_url == "https://cdn.example/icon.png"
        assert root.banner_url == "https://cdn.example/banner.png"
        assert root.deleted_at is None
        assert root.settings_version == 7

    actor = AdministrativeActor(uuid4(), True)
    requested_at = datetime(2026, 10, 19, 12, tzinfo=UTC)
    async with factory() as session:
        result = await delete_server(
            SqlAlchemyServerDeletionRepository(session),
            actor,
            community.server_id,
            name,
            clock=lambda: requested_at,
        )
    async with factory() as session:
        replay = await delete_server(
            SqlAlchemyServerDeletionRepository(session), actor, community.server_id, name
        )
        root = await session.get(Server, community.server_id)
        audit = await session.get(ServerDeletion, community.server_id)
        assert root.icon_url is root.banner_url is None
        assert root.settings_version == 7
        assert root.deleted_at == requested_at
        assert root.deleted_by_user_id == actor.user_id
        assert audit.deletion_event_id == result.deletion_event_id == replay.deletion_event_id

    headers = {"X-Discordia-User-Id": str(community.owner)}
    creation_replay = await invitation_client.post(
        "/api/v1/servers", headers=headers, json={"name": name, "request_id": str(request_id)}
    )
    assert creation_replay.status_code == 410
    assert (
        await invitation_client.get(f"/api/v1/servers/{community.server_id}", headers=headers)
    ).status_code == 404
    assert (await invitation_client.get("/api/v1/servers", headers=headers)).json()["servers"] == []
