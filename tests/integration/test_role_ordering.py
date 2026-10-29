"""Persisted role hierarchy, ceilings, revisions, and access precedence."""

import asyncio
from uuid import UUID

import pytest
from sqlalchemy import select

from app.db.session import create_session_factory
from app.modules.community.models import (
    Channel,
    ChannelRoleOverride,
    MembershipRole,
    Role,
)

pytestmark = pytest.mark.integration


def identity(user_id):
    return {"X-Discordia-User-Id": str(user_id)}


async def catalog(client, community, user_id=None):
    response = await client.get(
        f"/api/v1/servers/{community.server_id}/roles",
        headers=identity(user_id or community.owner),
    )
    assert response.status_code == 200, response.text
    return response.json()


async def reorder(client, community, role_id, before_role_id, access_version, user_id=None):
    return await client.put(
        f"/api/v1/servers/{community.server_id}/roles/order",
        headers=identity(user_id or community.owner),
        json={
            "role_id": str(role_id),
            "before_role_id": None if before_role_id is None else str(before_role_id),
            "access_version": str(access_version),
        },
    )


async def test_owner_move_is_atomic_versioned_and_idempotent(
    invitation_client,
    role_community,
    role_state,
):
    c = role_community
    before = await role_state(c.server_id)
    response = await reorder(
        invitation_client,
        c,
        c.roles["Text"],
        c.roles["Manager"],
        before["access_version"],
    )
    assert response.status_code == 200 and response.headers["Cache-Control"] == "no-store"
    body = response.json()
    assert set(body) == {"role", "access_version"}
    assert body["role"]["id"] == str(c.roles["Text"])
    assert body["role"]["hierarchy_position"] == 1
    assert body["role"]["version"] == 2
    assert body["access_version"] == str(before["access_version"] + 1)

    after = await role_state(c.server_id)
    positions = {row.id: row.hierarchy_position for row in after["roles"]}
    versions = {row.id: row.version for row in after["roles"]}
    assert positions[c.roles["Text"]] == 1
    assert positions[c.roles["Manager"]] == 3
    assert positions[c.roles["Voice"]] == 7
    assert {versions[role_id] for role_id in c.roles.values()} <= {1, 2}
    assert versions[c.roles["Text"]] == versions[c.roles["Manager"]] == 2
    assert versions[c.roles["Voice"]] == 2
    assert after["permissions"] == before["permissions"]
    assert after["assignments"] == before["assignments"]
    assert after["default_role_id"] == before["default_role_id"]
    assert after["access_version"] == before["access_version"] + 1
    before_event_ids = {event.id for event in before["outbox"]}
    new_events = [event for event in after["outbox"] if event.id not in before_event_ids]
    assert len(new_events) == 1
    event = new_events[0]
    assert event.event_type == "servers.permissions_changed.v1"
    assert event.access_version == after["access_version"]
    assert set(event.payload) == {"server_id", "access_version", "actor_id", "changed_at"}

    same = await reorder(
        invitation_client,
        c,
        c.roles["Text"],
        c.roles["Manager"],
        after["access_version"],
    )
    assert same.status_code == 200 and same.json()["access_version"] == str(after["access_version"])
    assert await role_state(c.server_id) == after


async def test_stale_base_foreign_and_invalid_commands_do_not_mutate(
    invitation_client,
    role_community,
    role_state,
):
    c = role_community
    before = await role_state(c.server_id)
    stale = await reorder(
        invitation_client,
        c,
        c.roles["Text"],
        c.roles["Voice"],
        before["access_version"] + 1,
    )
    assert stale.status_code == 409
    assert stale.json() == {"detail": "Role order version conflict"}
    base = await reorder(
        invitation_client,
        c,
        c.default_role_id,
        c.roles["Voice"],
        before["access_version"],
    )
    assert base.status_code == 409
    foreign = await reorder(
        invitation_client,
        c,
        UUID("00000000-0000-0000-0000-000000000001"),
        None,
        before["access_version"],
    )
    assert foreign.status_code == 404
    same_reference = await reorder(
        invitation_client,
        c,
        c.roles["Text"],
        c.roles["Text"],
        before["access_version"],
    )
    assert same_reference.status_code == 422
    assert await role_state(c.server_id) == before


async def test_non_owner_is_bounded_by_strongest_role_and_current_grants(
    invitation_client,
    runtime_engine,
    role_community,
    role_state,
):
    c = role_community
    before = await role_state(c.server_id)
    allowed = await reorder(
        invitation_client,
        c,
        c.roles["Text"],
        c.roles["Voice"],
        before["access_version"],
        c.manager,
    )
    assert allowed.status_code == 200, allowed.text
    current_version = allowed.json()["access_version"]

    for role_id, before_role_id in [
        (c.roles["Manager"], None),
        (c.roles["Voice"], c.roles["Manager"]),
    ]:
        denied = await reorder(
            invitation_client,
            c,
            role_id,
            before_role_id,
            current_version,
            c.manager,
        )
        assert denied.status_code == 403
        assert denied.json() == {"detail": "Cannot reorder a role at or above your hierarchy"}

    named_only = await reorder(
        invitation_client,
        c,
        c.roles["Channels"],
        None,
        current_version,
        c.named_admin,
    )
    assert named_only.status_code == 403

    undelegable = await reorder(
        invitation_client,
        c,
        c.roles["Operations"],
        c.roles["Admin"],
        current_version,
        c.manager,
    )
    assert undelegable.status_code == 403
    assert undelegable.json() == {"detail": "Missing required permission"}

    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        text_channel = await session.scalar(
            select(Channel).where(Channel.server_id == c.server_id, Channel.kind == "text")
        )
        channel_only = Role(
            server_id=c.server_id,
            name="Channel-only authority",
            hierarchy_position=16,
        )
        session.add(channel_only)
        await session.flush([channel_only])
        session.add(
            ChannelRoleOverride(
                server_id=c.server_id,
                channel_id=text_channel.id,
                role_id=channel_only.id,
                permission="manage_messages",
                effect="allow",
            )
        )
    channel_denied = await reorder(
        invitation_client,
        c,
        channel_only.id,
        c.roles["Admin"],
        current_version,
        c.manager,
    )
    assert channel_denied.status_code == 403
    assert channel_denied.json() == {"detail": "Missing required permission"}

    administrator_move = await reorder(
        invitation_client,
        c,
        c.roles["Channels"],
        c.roles["Admin"],
        current_version,
        c.administrator,
    )
    assert administrator_move.status_code == 200, administrator_move.text


async def test_catalog_revision_exposes_reorder_between_pages(
    invitation_client,
    role_community,
):
    c = role_community
    first = await invitation_client.get(
        f"/api/v1/servers/{c.server_id}/roles",
        params={"limit": 2},
        headers=identity(c.member),
    )
    assert first.status_code == 200 and first.json()["next_cursor"] is not None
    observed = first.json()["access_version"]
    changed = await reorder(
        invitation_client,
        c,
        c.roles["Text"],
        c.roles["Manager"],
        observed,
    )
    assert changed.status_code == 200
    continuation = await invitation_client.get(
        f"/api/v1/servers/{c.server_id}/roles",
        params={"limit": 2, "cursor": first.json()["next_cursor"]},
        headers=identity(c.member),
    )
    assert continuation.status_code == 200
    assert continuation.json()["access_version"] != observed


async def test_concurrent_commands_with_one_observed_revision_commit_once(
    invitation_client,
    role_community,
    role_state,
):
    c = role_community
    before = await role_state(c.server_id)
    first, second = await asyncio.gather(
        reorder(
            invitation_client,
            c,
            c.roles["Text"],
            c.roles["Voice"],
            before["access_version"],
        ),
        reorder(
            invitation_client,
            c,
            c.roles["Channels"],
            c.roles["Admin"],
            before["access_version"],
        ),
    )
    assert sorted([first.status_code, second.status_code]) == [200, 409]
    conflict = first if first.status_code == 409 else second
    assert conflict.json() == {"detail": "Role order version conflict"}
    after = await role_state(c.server_id)
    assert after["access_version"] == before["access_version"] + 1
    before_ids = {event.id for event in before["outbox"]}
    events = [event for event in after["outbox"] if event.id not in before_ids]
    assert [event.event_type for event in events] == ["servers.permissions_changed.v1"]


async def test_reorder_changes_the_authoritative_channel_override_winner(
    invitation_client,
    runtime_engine,
    role_community,
):
    c = role_community
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        text_channel = await session.scalar(
            select(Channel).where(Channel.server_id == c.server_id, Channel.kind == "text")
        )
        session.add_all(
            [
                MembershipRole(
                    server_id=c.server_id,
                    membership_id=c.memberships[c.member],
                    role_id=role_id,
                )
                for role_id in (c.roles["Voice"], c.roles["Text"])
            ]
        )
        session.add_all(
            [
                ChannelRoleOverride(
                    server_id=c.server_id,
                    channel_id=text_channel.id,
                    role_id=c.roles["Voice"],
                    permission="send_messages",
                    effect="deny",
                ),
                ChannelRoleOverride(
                    server_id=c.server_id,
                    channel_id=text_channel.id,
                    role_id=c.roles["Text"],
                    permission="send_messages",
                    effect="allow",
                ),
            ]
        )

    async def decision():
        return await invitation_client.post(
            "/internal/v1/channel-access-decisions",
            headers={"X-Test-Selection-Service": "selection-access-test-only"},
            json={
                "user_id": str(c.member),
                "server_id": str(c.server_id),
                "channel_id": str(text_channel.id),
                "permission": "send_messages",
            },
        )

    denied = await decision()
    assert denied.status_code == 404 and denied.json() == {"allowed": False}
    page = await catalog(invitation_client, c)
    moved = await reorder(
        invitation_client,
        c,
        c.roles["Text"],
        c.roles["Voice"],
        page["access_version"],
    )
    assert moved.status_code == 200, moved.text
    allowed = await decision()
    assert allowed.status_code == 200 and allowed.json()["allowed"] is True
