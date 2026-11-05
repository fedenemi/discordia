"""Real transactions prove channel isolation, delegation, revisions and access reads."""

import asyncio
import subprocess
import sys
from pathlib import Path
from uuid import uuid4

import pytest
import pytest_asyncio
from fastapi import HTTPException
from httpx import ASGITransport, AsyncClient
from sqlalchemy import delete, func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import create_async_engine

from app.core import health
from app.core.config import InternalServiceSettings
from app.core.factory import create_app
from app.db.session import create_session_factory
from app.modules.community import channel_permission_repository
from app.modules.community.channel_permission_schemas import ReplaceChannelRoleOverrideRequest
from app.modules.community.channel_permissions import replace_channel_role_override
from app.modules.community.models import (
    Channel,
    ChannelRoleOverride,
    CommunityOutbox,
    MembershipRole,
    RolePermission,
    Server,
)
from tests.integration.test_role_concurrency import cancel_pending, wait_until_blocked

pytestmark = pytest.mark.integration
AUTH = {"X-Service-Authorization": "channel-overrides-test-only"}


def path(c, *, channel=None, role=None):
    return (
        f"/api/v1/servers/{c.server_id}/channels/{channel or c.text_channel}"
        f"/role-overrides/{role or c.default_role_id}"
    )


def actor(user):
    return {"X-Discordia-User-Id": str(user)}


@pytest_asyncio.fixture
async def client(runtime_engine, integration_database):
    settings = integration_database.runtime.model_copy(
        update={
            "internal": InternalServiceSettings(service_credential=AUTH["X-Service-Authorization"]),
        }
    )
    app = create_app(settings)
    app.state.settings = settings
    app.state.session_factory = create_session_factory(runtime_engine)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        yield client


async def save(client, c, *, allow=(), deny=(), version="1", user=None, channel=None, role=None):
    return await client.put(
        path(c, channel=channel, role=role),
        headers=actor(user or c.owner),
        json={"allow": list(allow), "deny": list(deny), "version": version},
    )


async def access(client, c, permission, *, user=None, channel=None):
    return await client.post(
        "/internal/v1/channel-access-decisions",
        headers=AUTH,
        json={
            "user_id": str(user or c.member),
            "channel_id": str(channel or c.text_channel),
            "server_id": str(c.server_id),
            "permission": permission,
        },
    )


async def state(runtime_engine, c):
    async with create_session_factory(runtime_engine)() as session:
        return (
            await session.scalar(select(Server.access_version).where(Server.id == c.server_id)),
            await session.scalar(
                select(Channel.permissions_version).where(Channel.id == c.text_channel)
            ),
            (
                await session.execute(
                    select(ChannelRoleOverride.permission, ChannelRoleOverride.effect)
                    .where(ChannelRoleOverride.server_id == c.server_id)
                    .order_by(ChannelRoleOverride.permission)
                )
            ).all(),
            await session.scalar(
                select(func.count())
                .select_from(CommunityOutbox)
                .where(
                    CommunityOutbox.server_id == c.server_id,
                    CommunityOutbox.event_type == "servers.permissions_changed.v1",
                )
            ),
        )


async def test_save_noop_stale_clear_and_atomic_versions(
    client, runtime_engine, role_edit_community
):
    c = role_edit_community
    before = await state(runtime_engine, c)
    read = await client.get(path(c), headers=actor(c.owner))
    assert read.status_code == 200 and read.json()["allow"] == read.json()["deny"] == []
    response = await save(client, c, deny=["send_messages", "send_messages"])
    assert response.status_code == 200, response.text
    assert response.headers["Cache-Control"] == "no-store"
    assert response.json() == {
        "server_id": str(c.server_id),
        "channel_id": str(c.text_channel),
        "role_id": str(c.default_role_id),
        "allow": [],
        "deny": ["send_messages"],
        "version": "2",
        "access_version": str(before[0] + 1),
    }
    changed = await state(runtime_engine, c)
    assert changed == (before[0] + 1, 2, [("send_messages", "deny")], before[3] + 1)
    assert (await save(client, c, deny=["send_messages"], version="2")).status_code == 200
    assert (await save(client, c, deny=["send_messages"])).status_code == 409
    assert await state(runtime_engine, c) == changed
    cleared = await client.request("DELETE", path(c), headers=actor(c.owner), json={"version": "2"})
    assert cleared.status_code == 200 and cleared.json()["version"] == "3"
    assert cleared.json()["deny"] == []
    assert (await save(client, c)).status_code == 409
    async with create_session_factory(runtime_engine)() as session:
        event = (
            await session.scalars(
                select(CommunityOutbox).where(
                    CommunityOutbox.server_id == c.server_id,
                    CommunityOutbox.event_type == "servers.permissions_changed.v1",
                )
            )
        ).first()
        assert set(event.payload) == {"server_id", "access_version", "actor_id", "changed_at"}


async def test_denial_is_channel_local_and_changes_navigation_and_pages(
    client,
    runtime_engine,
    role_edit_community,
):
    c = role_edit_community
    other = uuid4()
    async with create_session_factory(runtime_engine).begin() as session:
        session.add(
            Channel(
                id=other,
                server_id=c.server_id,
                category_id=None,
                name="other",
                kind="text",
                position=2,
            )
        )
    assert (await save(client, c, deny=["view_channels"])).status_code == 200
    for permission in ["view_channels", "send_messages", "manage_messages", "add_reactions"]:
        denied = await access(client, c, permission)
        assert denied.status_code == 404 and denied.json() == {"allowed": False}
    assert (await access(client, c, "view_channels", channel=other)).status_code == 200
    assert (await access(client, c, "connect_voice", channel=c.voice_channel)).status_code == 200
    nav = await client.get(f"/api/v1/servers/{c.server_id}", headers=actor(c.member))
    assert nav.status_code == 200
    assert {row["id"] for row in nav.json()["channels"]} == {str(other), str(c.voice_channel)}
    page = await client.post(
        "/internal/v1/channel-access-decisions",
        headers=AUTH,
        json={
            "user_id": str(c.member),
            "server_id": str(c.server_id),
            "limit": 1,
        },
    )
    assert page.status_code == 200 and page.json()["text_channel_ids"] == [str(other)]
    assert page.json()["next_cursor"] is None
    async with create_session_factory(runtime_engine)() as session:
        grants = set(
            (
                await session.scalars(
                    select(RolePermission.permission).where(
                        RolePermission.role_id == c.default_role_id
                    )
                )
            ).all()
        )
        assert {"view_channels", "send_messages"} <= grants


async def test_stronger_role_allow_wins_lower_deny_and_owner_admin_bypass(
    client, runtime_engine, role_edit_community
):
    c = role_edit_community
    async with create_session_factory(runtime_engine).begin() as session:
        session.add(
            MembershipRole(
                server_id=c.server_id,
                membership_id=c.memberships[c.member],
                role_id=c.roles["Text"],
            )
        )
    assert (await save(client, c, allow=["send_messages"], role=c.roles["Text"])).status_code == 200
    assert (await save(client, c, deny=["send_messages"], version="2")).status_code == 200
    assert (await access(client, c, "send_messages")).status_code == 200
    for user in [c.owner, c.administrator]:
        assert (await access(client, c, "send_messages", user=user)).status_code == 200
    assert (await access(client, c, "view_channels")).status_code == 200


async def test_channel_only_allow_restores_visibility_and_deny_removes_it(
    client,
    runtime_engine,
    role_edit_community,
):
    c = role_edit_community
    async with create_session_factory(runtime_engine).begin() as session:
        await session.execute(
            delete(RolePermission).where(RolePermission.role_id == c.default_role_id)
        )
    assert (await save(client, c, allow=["view_channels", "send_messages"])).status_code == 200
    assert (await access(client, c, "send_messages")).status_code == 200
    nav = await client.get(f"/api/v1/servers/{c.server_id}", headers=actor(c.member))
    assert [row["id"] for row in nav.json()["channels"]] == [str(c.text_channel)]
    page = await client.post(
        "/internal/v1/channel-access-decisions",
        headers=AUTH,
        json={
            "user_id": str(c.member),
            "server_id": str(c.server_id),
            "limit": 1,
        },
    )
    assert page.json()["text_channel_ids"] == [str(c.text_channel)]
    assert (await save(client, c, version="2")).status_code == 200
    assert (await access(client, c, "view_channels")).status_code == 404


@pytest.mark.parametrize("user", ["member", "named_admin", "channel_manager", "outsider"])
async def test_unauthorized_actors_cannot_discover_or_mutate(
    client, runtime_engine, role_edit_community, user
):
    c = role_edit_community
    before = await state(runtime_engine, c)
    for role in [c.default_role_id, uuid4()]:
        response = await save(client, c, deny=["view_channels"], user=getattr(c, user), role=role)
        assert response.status_code == (404 if user == "outsider" else 403)
        assert response.headers["Cache-Control"] == "no-store"
    assert await state(runtime_engine, c) == before


async def test_manager_cannot_clear_a_deny_or_delegate_a_channel_power_they_lack(
    client,
    runtime_engine,
    role_edit_community,
):
    c = role_edit_community
    assert (await save(client, c, deny=["send_messages"], user=c.manager)).status_code == 200
    assert (
        await save(client, c, deny=["send_messages"], role=c.roles["Text"], version="2")
    ).status_code == 200
    before = await state(runtime_engine, c)
    denied = await save(client, c, version="3", user=c.manager)
    assert denied.status_code == 403
    assert await state(runtime_engine, c) == before
    # Removing the restrictive role is also an access-bearing role operation.
    response = await client.delete(
        f"/api/v1/servers/{c.server_id}/members/{c.memberships[c.manager]}/roles/{c.roles['Text']}",
        headers=actor(c.manager),
    )
    assert response.status_code == 403


@pytest.mark.parametrize(
    "bad",
    [
        {"allow": ["administrator"], "deny": [], "version": "1"},
        {"allow": ["view_channels"], "deny": ["view_channels"], "version": "1"},
        {"allow": [], "deny": [], "version": 1},
        {"allow": [], "deny": [], "version": "01"},
        {"allow": [], "deny": [], "version": "9223372036854775808"},
        {"allow": ["speak"], "deny": [], "version": "1"},
        {"allow": [], "deny": [], "version": "1", "actor_id": "private-input"},
    ],
)
async def test_strict_shapes_and_channel_kind_fail_without_changes(
    client,
    runtime_engine,
    role_edit_community,
    bad,
):
    c = role_edit_community
    before = await state(runtime_engine, c)
    response = await client.put(path(c), headers=actor(c.owner), json=bad)
    assert response.status_code == 422 and "private-input" not in response.text
    assert response.headers["Cache-Control"] == "no-store"
    assert await state(runtime_engine, c) == before


async def test_different_roles_share_channel_revision_but_other_channels_do_not(
    client,
    role_edit_community,
):
    c = role_edit_community
    first, second = await asyncio.gather(
        save(client, c, deny=["send_messages"]),
        save(client, c, deny=["send_messages"], role=c.roles["Text"]),
    )
    assert sorted([first.status_code, second.status_code]) == [200, 409]
    assert (await save(client, c, deny=["speak"], channel=c.voice_channel)).status_code == 200


async def test_failed_flush_path_rolls_back_rules_versions_and_outbox(
    client,
    runtime_engine,
    role_edit_community,
    monkeypatch,
):
    c = role_edit_community
    before = await state(runtime_engine, c)
    real = channel_permission_repository.replace_rules

    async def fail_after_flush(*args, **kwargs):
        await real(*args, **kwargs)
        raise RuntimeError("test-only failure after staging")

    monkeypatch.setattr(channel_permission_repository, "replace_rules", fail_after_flush)
    with pytest.raises(RuntimeError, match="test-only"):
        await save(client, c, deny=["view_channels"])
    assert await state(runtime_engine, c) == before


async def test_waiting_save_rechecks_manager_authority(runtime_engine, role_edit_community):
    c = role_edit_community
    factory = create_session_factory(runtime_engine)
    pid = asyncio.get_running_loop().create_future()

    async def contender():
        async with factory() as session:
            pid.set_result(await session.scalar(select(func.pg_backend_pid())))
            return await replace_channel_role_override(
                session,
                c.manager,
                c.server_id,
                c.text_channel,
                c.default_role_id,
                ReplaceChannelRoleOverrideRequest(allow=[], deny=["send_messages"], version="1"),
            )

    tasks = []
    try:
        async with factory.begin() as holder:
            await holder.scalar(select(Server.id).where(Server.id == c.server_id).with_for_update())
            task = asyncio.create_task(contender())
            tasks.append(task)
            await wait_until_blocked(factory, pid)
            await holder.execute(
                delete(RolePermission).where(
                    RolePermission.role_id == c.roles["Manager"],
                    RolePermission.permission == "manage_roles",
                )
            )
        with pytest.raises(HTTPException) as failure:
            await task
        assert failure.value.status_code == 403
        assert (await state(runtime_engine, c))[1:] == (1, [], 0)
    finally:
        await cancel_pending(tasks)


async def test_constraints_scope_effect_and_duplicate_rule(runtime_engine, role_edit_community):
    c = role_edit_community
    factory = create_session_factory(runtime_engine)
    for changes in [
        {"effect": "bogus"},
        {"permission": "administrator"},
        {"channel_id": uuid4()},
        {"role_id": uuid4()},
    ]:
        async with factory() as session:
            session.add(
                ChannelRoleOverride(
                    server_id=c.server_id,
                    **{
                        "channel_id": c.text_channel,
                        "role_id": c.default_role_id,
                        "permission": "view_channels",
                        "effect": "deny",
                        **changes,
                    },
                )
            )
            with pytest.raises(IntegrityError):
                await session.flush()


async def test_real_readiness_rejects_missing_override_check(client, integration_database):
    assert (await client.get("/readyz")).status_code == 200
    engine = create_async_engine(integration_database.migration.url, hide_parameters=True)
    try:
        async with engine.connect() as connection:
            transaction = await connection.begin()
            await connection.execute(
                text(
                    "ALTER TABLE channel_role_overrides "
                    "DROP CONSTRAINT ck_channel_role_overrides_effect"
                )
            )
            # Catalog checks share the uncommitted schema view on this connection.
            row = (
                await connection.execute(
                    text(health.SCHEMA_READINESS_QUERY.replace("$1", ":revision")),
                    {"revision": health.EXPECTED_DATABASE_REVISION},
                )
            ).one()
            assert row.channel_overrides_ready is False
            await transaction.rollback()
    finally:
        await engine.dispose()
    assert (await client.get("/readyz")).status_code == 200


async def test_downgrade_refuses_active_rules_and_cleared_revision(
    client, role_edit_community, integration_database
):
    c = role_edit_community
    assert (await save(client, c, deny=["send_messages"])).status_code == 200

    def attempt():
        # Retain the independent metrics branch so its history guard cannot mask ours.
        result = subprocess.run(
            [
                sys.executable,
                "-m",
                "alembic",
                "downgrade",
                "0012_channel_role_overrides@0011_add_reactions",
            ],
            cwd=Path(__file__).parents[2],
            env=integration_database.migration_environment(),
            capture_output=True,
            text=True,
            timeout=30,
        )
        assert (
            result.returncode != 0
            and "Channel permission state prevents downgrade" in result.stderr
        )

    attempt()
    assert (await save(client, c, version="2")).status_code == 200
    attempt()
    assert (await client.get(path(c), headers=actor(c.owner))).json()["version"] == "3"
