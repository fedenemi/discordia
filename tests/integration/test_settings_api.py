"""Prove settings policy and atomic writes against committed PostgreSQL state."""

import asyncio
from datetime import UTC, datetime, timedelta
from unittest.mock import patch
from uuid import uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy import delete, select, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.db.session import create_session_factory
from app.modules.community import ordering_repository, repository
from app.modules.community.models import (
    CommunityOutbox,
    MemberMute,
    Membership,
    MembershipRole,
    RolePermission,
    Server,
)
from app.modules.community.settings import read_settings, save_settings
from app.modules.community.settings_schemas import ServerSettingsRequest

pytestmark = pytest.mark.integration
SETTINGS_EVENT = "servers.settings_changed.v1"


def identity(user):
    return {"X-Discordia-User-Id": str(user), "X-Discordia-Is-Staff": "true"}


def endpoint(community):
    return f"/api/v1/servers/{community.server_id}/settings"


async def snapshot(factory, server_id):
    async with factory() as session:
        root = await session.get(Server, server_id)
        events = (
            await session.scalars(
                select(CommunityOutbox)
                .where(CommunityOutbox.server_id == server_id)
                .order_by(CommunityOutbox.id)
            )
        ).all()
        memberships = (
            await session.execute(
                select(Membership.id, Membership.user_id)
                .where(Membership.server_id == server_id)
                .order_by(Membership.id)
            )
        ).all()
        return {
            "name": root.name,
            "icon_url": root.icon_url,
            "banner_url": root.banner_url,
            "settings_version": root.settings_version,
            "updated_at": root.updated_at,
            "owner_membership_id": root.owner_membership_id,
            "default_role_id": root.default_role_id,
            "access_version": root.access_version,
            "order_version": root.order_version,
            "events": [(row.id, row.event_type, row.access_version, row.payload) for row in events],
            "memberships": memberships,
        }


@pytest.mark.parametrize(
    "actor_name", ["owner", "administrator", "inviter", "unprivileged", "outsider"]
)
async def test_authority_settings_and_capability_agree(
    runtime_engine, invitation_community, invitation_client, actor_name
):
    c = invitation_community
    factory = create_session_factory(runtime_engine)
    actor = getattr(c, actor_name) if actor_name != "outsider" else uuid4()
    before = await snapshot(factory, c.server_id)
    authorized = actor_name in {"owner", "administrator"}
    expected = 200 if authorized else 404 if actor_name == "outsider" else 403
    read = await invitation_client.get(endpoint(c), headers=identity(actor))
    assert read.status_code == expected
    assert read.headers["Cache-Control"] == "no-store"
    write = await invitation_client.patch(
        endpoint(c), headers=identity(actor), json={"settings_version": "1", "name": "Changed"}
    )
    assert write.status_code == expected
    assert write.headers["Cache-Control"] == "no-store"
    if authorized:
        assert read.json() == {
            "server_id": str(c.server_id),
            "name": before["name"],
            "icon_url": None,
            "banner_url": None,
            "settings_version": "1",
        }
        assert write.json() == {**read.json(), "name": "Changed", "settings_version": "2"}
    else:
        detail = "Server not found" if actor_name == "outsider" else "Missing required permission"
        assert read.json() == write.json() == {"detail": detail}
        assert await snapshot(factory, c.server_id) == before
    detail = await invitation_client.get(f"/api/v1/servers/{c.server_id}", headers=identity(actor))
    if actor_name != "outsider":
        assert detail.status_code == 200
        assert detail.json()["can_manage_server_settings"] is authorized
    if actor_name == "unprivileged":
        assert detail.json()["categories"] == detail.json()["channels"] == []


async def test_mute_does_not_withdraw_administrator_settings_authority(
    runtime_engine, invitation_community, invitation_client
):
    c = invitation_community
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        session.add(
            MemberMute(
                server_id=c.server_id,
                membership_id=c.memberships[c.administrator],
                created_by_user_id=c.owner,
                request_id=uuid4(),
                expires_at=datetime.now(UTC) + timedelta(hours=1),
            )
        )
    response = await invitation_client.patch(
        endpoint(c),
        headers=identity(c.administrator),
        json={"settings_version": "1", "name": "Muted administrator"},
    )
    assert response.status_code == 200


async def test_manager_grants_and_unassigned_admin_role_are_not_authority(
    runtime_engine, invitation_community, invitation_client
):
    c = invitation_community
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        for permission in ["manage_roles", "manage_channels"]:
            session.add(RolePermission(role_id=c.default_role_id, permission=permission))
    response = await invitation_client.patch(
        endpoint(c), headers=identity(c.inviter), json={"settings_version": "1", "name": "Denied"}
    )
    assert response.status_code == 403
    response = await invitation_client.get(endpoint(c), headers=identity(c.unprivileged))
    assert response.status_code == 403


async def test_former_owner_with_independent_admin_grant_can_still_save(
    runtime_engine, invitation_community, invitation_client
):
    c = invitation_community
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        root = await ordering_repository.lock_active_server(session, c.server_id)
        old_owner = root.owner_membership_id
        admin_role = await session.scalar(
            select(MembershipRole.role_id).where(
                MembershipRole.membership_id == c.memberships[c.administrator]
            )
        )
        session.add(
            MembershipRole(server_id=c.server_id, membership_id=old_owner, role_id=admin_role)
        )
        root.owner_membership_id = c.memberships[c.peer]
    response = await invitation_client.patch(
        endpoint(c),
        headers=identity(c.owner),
        json={"settings_version": "1", "name": "Independent administrator"},
    )
    assert response.status_code == 200


async def test_cancelled_settings_read_releases_snapshot(runtime_engine, invitation_community):
    c = invitation_community
    factory = create_session_factory(runtime_engine)
    entered = asyncio.Event()

    async def paused_permissions(*args):
        entered.set()
        await asyncio.Event().wait()

    async with factory() as session:
        with patch.object(repository, "get_effective_permissions", paused_permissions):
            task = asyncio.create_task(read_settings(session, c.owner, c.server_id))
            try:
                await asyncio.wait_for(entered.wait(), timeout=5)
            finally:
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
            assert not session.in_transaction()


@pytest.mark.parametrize("multipart", [False, True])
async def test_change_and_checked_noops_preserve_other_state(
    runtime_engine, invitation_community, invitation_client, multipart
):
    c = invitation_community
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        root = await session.get(Server, c.server_id)
        root.icon_url = "https://images.example/icon.png"
        root.banner_url = "https://images.example/banner.png"
        root.updated_at = datetime(2020, 1, 1, tzinfo=UTC)
    before = await snapshot(factory, c.server_id)
    fields = {
        "settings_version": "1",
        "name": "  New Name  ",
        "icon_action": "keep",
        "banner_action": "keep",
    }
    arguments = (
        {"files": {key: (None, value) for key, value in fields.items()}}
        if multipart
        else {"json": fields}
    )
    response = await invitation_client.patch(endpoint(c), headers=identity(c.owner), **arguments)
    assert response.status_code == 200
    assert response.json() == {
        "server_id": str(c.server_id),
        "name": "New Name",
        "icon_url": before["icon_url"],
        "banner_url": before["banner_url"],
        "settings_version": "2",
    }
    after = await snapshot(factory, c.server_id)
    for field in [
        "icon_url",
        "banner_url",
        "owner_membership_id",
        "default_role_id",
        "access_version",
        "order_version",
        "memberships",
    ]:
        assert after[field] == before[field]
    assert after["updated_at"] > before["updated_at"]
    assert after["settings_version"] == 2
    new_events = [event for event in after["events"] if event not in before["events"]]
    assert len(new_events) == 1
    assert new_events[0][1:] == (
        SETTINGS_EVENT,
        before["access_version"],
        {"server_id": str(c.server_id), "settings_version": "2"},
    )
    for no_op in [{"settings_version": "2"}, {"settings_version": "2", "name": " New Name "}]:
        response = await invitation_client.patch(endpoint(c), headers=identity(c.owner), json=no_op)
        assert response.status_code == 200
        assert response.json()["settings_version"] == "2"
        assert await snapshot(factory, c.server_id) == after
    for actor in [c.owner, c.peer, c.unprivileged]:
        headers = identity(actor)
        listing = await invitation_client.get("/api/v1/servers", headers=headers)
        navigation = await invitation_client.get(f"/api/v1/servers/{c.server_id}", headers=headers)
        assert (
            listing.json()["servers"][0]["name"]
            == navigation.json()["server"]["name"]
            == "New Name"
        )
        assert navigation.json()["server"]["settings_version"] == "2"
    admission = await invitation_client.post(
        "/internal/v1/server-navigation-access-decisions",
        json={"server_id": str(c.server_id), "user_id": str(c.unprivileged)},
        headers={"X-Test-Selection-Service": "selection-access-test-only"},
    )
    assert admission.status_code == 200
    assert admission.json()["settings_version"] == "2"
    assert admission.json()["access_version"] == str(before["access_version"])
    assert admission.json()["membership_id"] == str(c.memberships[c.unprivileged])


@pytest.mark.parametrize(
    "payload",
    [
        {"settings_version": "1", "name": "New"},
        {"settings_version": "1"},
        {"settings_version": "9223372036854775807", "name": "Changed"},
    ],
)
async def test_stale_and_exhausted_revision_do_not_write(
    runtime_engine, invitation_community, invitation_client, payload
):
    c = invitation_community
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        root = await session.get(Server, c.server_id)
        root.settings_version = 9223372036854775807
    before = await snapshot(factory, c.server_id)
    response = await invitation_client.patch(endpoint(c), headers=identity(c.owner), json=payload)
    assert response.status_code == 409
    assert response.json() == {
        "detail": "Server settings version exhausted"
        if payload["settings_version"] == "9223372036854775807"
        else "Server settings version conflict"
    }
    assert await snapshot(factory, c.server_id) == before
    no_op = await invitation_client.patch(
        endpoint(c),
        headers=identity(c.owner),
        json={"settings_version": "9223372036854775807", "name": before["name"]},
    )
    assert no_op.status_code == 200
    assert no_op.json()["settings_version"] == "9223372036854775807"
    assert await snapshot(factory, c.server_id) == before


async def test_combined_media_request_cannot_partially_rename(
    runtime_engine, invitation_community, invitation_client
):
    c = invitation_community
    factory = create_session_factory(runtime_engine)
    before = await snapshot(factory, c.server_id)
    for action in ["remove", "replace"]:
        response = await invitation_client.patch(
            endpoint(c),
            headers=identity(c.owner),
            json={"settings_version": "1", "name": "Unsaved", "banner_action": action},
        )
        assert response.status_code == 422
        assert await snapshot(factory, c.server_id) == before
    denied = await invitation_client.patch(
        endpoint(c),
        headers=identity(c.unprivileged),
        json={"settings_version": "9", "name": "Denied before conflict"},
    )
    assert denied.status_code == 403


@pytest.mark.parametrize("failure", ["flush", "commit"])
async def test_failed_transaction_rolls_back_all_settings_and_intent(
    runtime_engine, invitation_community, failure
):
    c = invitation_community
    factory = create_session_factory(runtime_engine)
    before = await snapshot(factory, c.server_id)

    class FailedSession(AsyncSession):
        async def flush(self, *args, **kwargs):
            await super().flush(*args, **kwargs)
            if failure == "flush":
                raise RuntimeError("test-only flush failure")

        async def commit(self):
            await self.flush()
            raise RuntimeError("test-only commit failure")

    failing_factory = async_sessionmaker(
        runtime_engine, class_=FailedSession, expire_on_commit=False
    )
    with pytest.raises(RuntimeError, match="test-only"):
        async with failing_factory() as session:
            await save_settings(
                session,
                c.owner,
                c.server_id,
                ServerSettingsRequest(settings_version="1", name="Never committed"),
            )
    assert await snapshot(factory, c.server_id) == before


async def await_blocked(holder, pid):
    """Observe the actual PostgreSQL row-lock wait instead of relying on a delay."""
    for _ in range(200):
        if await holder.scalar(
            text("SELECT cardinality(pg_blocking_pids(:pid)) > 0"), {"pid": pid}
        ):
            return
        await asyncio.sleep(0.01)
    pytest.fail("Settings contender did not wait on the server fence")


@pytest.mark.parametrize(
    "transition",
    ["rename", "revoke_grant", "remove_assignment", "owner", "membership", "suspend", "delete"],
)
async def test_waiting_save_refreshes_current_authority_and_revision(
    runtime_engine, invitation_community, transition
):
    c = invitation_community
    factory = create_session_factory(runtime_engine)
    actor = (
        c.administrator
        if transition in {"revoke_grant", "remove_assignment", "membership"}
        else c.owner
    )
    async with factory() as contender, factory() as holder:
        # Deliberately preload stale ORM metadata before waiting on a real root lock.
        stale_root = await contender.get(Server, c.server_id)
        assert stale_root.settings_version == 1
        pid = await contender.scalar(text("SELECT pg_backend_pid()"))
        root = await ordering_repository.lock_active_server(holder, c.server_id)
        task = asyncio.create_task(
            save_settings(
                contender,
                actor,
                c.server_id,
                ServerSettingsRequest(settings_version="1", name="Contender"),
            )
        )
        try:
            await await_blocked(holder, pid)
            if transition == "rename":
                # A real winning save shares holder's fence and commits its intent.
                await save_settings(
                    holder,
                    c.owner,
                    c.server_id,
                    ServerSettingsRequest(settings_version="1", name="Winner"),
                )
            elif transition == "revoke_grant":
                admin_role = await holder.scalar(
                    select(MembershipRole.role_id).where(
                        MembershipRole.membership_id == c.memberships[actor]
                    )
                )
                await holder.execute(
                    delete(RolePermission).where(
                        RolePermission.role_id == admin_role,
                        RolePermission.permission == "administrator",
                    )
                )
            elif transition == "remove_assignment":
                await holder.execute(
                    delete(MembershipRole).where(
                        MembershipRole.membership_id == c.memberships[actor]
                    )
                )
            elif transition == "owner":
                root.owner_membership_id = c.memberships[c.peer]
            elif transition == "membership":
                await holder.execute(
                    delete(Membership).where(Membership.id == c.memberships[actor])
                )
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
            if transition != "rename":
                await holder.commit()
            with pytest.raises(HTTPException) as error:
                await asyncio.wait_for(task, timeout=5)
            assert error.value.status_code == (
                409
                if transition == "rename"
                else 403
                if transition in {"revoke_grant", "remove_assignment", "owner"}
                else 404
            )
        finally:
            if not task.done():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
            await contender.rollback()
    after = await snapshot(factory, c.server_id)
    assert after["name"] == ("Winner" if transition == "rename" else "Invitation study group")
    assert after["settings_version"] == (2 if transition == "rename" else 1)
    settings_events = [event for event in after["events"] if event[1] == SETTINGS_EVENT]
    assert len(settings_events) == (1 if transition == "rename" else 0)
    if transition == "delete":
        assert after["icon_url"] is after["banner_url"] is None
        assert after["memberships"] == []


async def test_read_snapshot_survives_concurrent_revocation_then_next_read_denies(
    runtime_engine, invitation_community
):
    c = invitation_community
    factory = create_session_factory(runtime_engine)
    entered, proceed = asyncio.Event(), asyncio.Event()
    original = repository.get_effective_permissions

    async def delayed_permissions(*args):
        if args[0] is reader:
            entered.set()
            await asyncio.wait_for(proceed.wait(), timeout=10)
        return await original(*args)

    async with factory() as reader:
        with patch.object(repository, "get_effective_permissions", delayed_permissions):
            task = asyncio.create_task(read_settings(reader, c.administrator, c.server_id))
            try:
                await asyncio.wait_for(entered.wait(), timeout=5)
                async with factory() as writer:
                    await ordering_repository.lock_active_server(writer, c.server_id)
                    await writer.execute(
                        delete(MembershipRole).where(
                            MembershipRole.membership_id == c.memberships[c.administrator]
                        )
                    )
                    await save_settings(
                        writer,
                        c.owner,
                        c.server_id,
                        ServerSettingsRequest(settings_version="1", name="New snapshot"),
                    )
                proceed.set()
                observed = await asyncio.wait_for(task, timeout=5)
                assert observed.name == "Invitation study group"
                assert observed.settings_version == "1"
                assert not reader.in_transaction()
            finally:
                proceed.set()
                if not task.done():
                    task.cancel()
                    await asyncio.gather(task, return_exceptions=True)
        with pytest.raises(HTTPException) as error:
            await read_settings(reader, c.administrator, c.server_id)
        assert error.value.status_code == 403
        assert not reader.in_transaction()
