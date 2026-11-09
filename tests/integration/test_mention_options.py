"""Public selector policy and bounded keysets against real PostgreSQL."""

from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import delete, event, update

from app.db.session import create_session_factory
from app.modules.community.models import (
    ChannelRoleOverride,
    MemberMute,
    Membership,
    MembershipRole,
    RolePermission,
    Server,
)

pytestmark = pytest.mark.integration


def endpoint(c):
    return f"/api/v1/servers/{c.server_id}/channels/{c.text_channel}/mention-options"


async def options(client, c, *, actor=None, kind="user", **query):
    response = await client.get(
        endpoint(c),
        params={"kind": kind, **query},
        headers={"X-Discordia-User-Id": str(actor or c.member)},
    )
    assert response.headers["Cache-Control"] == "no-store"
    return response


async def test_ordinary_writer_sees_visible_users_without_administrative_roster(
    invitation_client,
    role_edit_community,
):
    c = role_edit_community
    response = await options(invitation_client, c)
    assert response.status_code == 200
    body = response.json()
    assert {str(c.owner), str(c.member), str(c.manager), str(c.administrator), str(c.peer)} == {
        option["target_id"] for option in body["options"]
    }
    assert body["can_mention_everyone"] is False and body["next_cursor"] is None
    assert all(set(option) == {"kind", "target_id"} for option in body["options"])
    assert (await options(invitation_client, c, kind="role")).json() == {
        "options": [],
        "next_cursor": None,
        "can_mention_everyone": False,
    }
    roster = await invitation_client.get(
        f"/api/v1/servers/{c.server_id}/members",
        headers={"X-Discordia-User-Id": str(c.member)},
    )
    assert roster.status_code == 403


@pytest.mark.parametrize("actor", ["owner", "administrator", "member"])
async def test_mass_permission_and_bypasses_with_paginated_minimal_roles(
    invitation_client,
    role_edit_community,
    runtime_engine,
    actor,
):
    c = role_edit_community
    if actor == "member":
        async with create_session_factory(runtime_engine).begin() as session:
            session.add(RolePermission(role_id=c.default_role_id, permission="mention_everyone"))
    actual, cursor = [], None
    while True:
        response = await options(
            invitation_client,
            c,
            actor=getattr(c, actor),
            kind="role",
            limit=2,
            **({"cursor": cursor} if cursor else {}),
        )
        assert response.status_code == 200
        body = response.json()
        assert body["can_mention_everyone"] is True
        assert all(set(option) == {"kind", "target_id", "name"} for option in body["options"])
        actual.extend(option["target_id"] for option in body["options"])
        cursor = body["next_cursor"]
        if cursor is None:
            break
    assert len(actual) == len(set(actual)) == len(c.roles) + 1
    assert set(actual) == {str(role) for role in [c.default_role_id, *c.roles.values()]}


async def test_private_channel_filters_before_limit_and_recipient_mute_keeps_visibility(
    invitation_client,
    role_edit_community,
    runtime_engine,
):
    c = role_edit_community
    async with create_session_factory(runtime_engine).begin() as session:
        session.add(
            ChannelRoleOverride(
                server_id=c.server_id,
                channel_id=c.text_channel,
                role_id=c.default_role_id,
                permission="view_channels",
                effect="deny",
            )
        )
        session.add(
            MemberMute(
                server_id=c.server_id,
                membership_id=c.memberships[c.administrator],
                created_by_user_id=c.owner,
                request_id=uuid4(),
                expires_at=datetime.now(UTC) + timedelta(minutes=5),
            )
        )
    actual, cursor = [], None
    while True:
        response = await options(
            invitation_client,
            c,
            actor=c.owner,
            limit=1,
            **({"cursor": cursor} if cursor else {}),
        )
        assert response.status_code == 200
        body = response.json()
        actual.extend(option["target_id"] for option in body["options"])
        cursor = body["next_cursor"]
        if cursor is None:
            break
    assert set(actual) == {str(c.owner), str(c.manager), str(c.administrator)}
    assert len(actual) == 3
    assert (await options(invitation_client, c)).status_code == 404


@pytest.mark.parametrize("actor", ["outsider", "named_admin", "channel_manager"])
async def test_discovery_requires_membership_and_sending(
    invitation_client, role_edit_community, actor
):
    c = role_edit_community
    response = await options(invitation_client, c, actor=getattr(c, actor))
    assert response.status_code == 404
    assert response.json() == {"detail": "Mention options unavailable"}


@pytest.mark.parametrize("change", ["mute", "send_deny", "suspend", "remove"])
async def test_continuation_rechecks_authority(
    invitation_client,
    role_edit_community,
    runtime_engine,
    change,
):
    c = role_edit_community
    first = (await options(invitation_client, c, limit=1)).json()
    assert first["next_cursor"]
    async with create_session_factory(runtime_engine).begin() as session:
        if change == "mute":
            session.add(
                MemberMute(
                    server_id=c.server_id,
                    membership_id=c.memberships[c.member],
                    created_by_user_id=c.owner,
                    request_id=uuid4(),
                    expires_at=datetime.now(UTC) + timedelta(minutes=5),
                )
            )
        elif change == "send_deny":
            session.add(
                ChannelRoleOverride(
                    server_id=c.server_id,
                    channel_id=c.text_channel,
                    role_id=c.default_role_id,
                    permission="send_messages",
                    effect="deny",
                )
            )
        elif change == "suspend":
            await session.execute(
                update(Server)
                .where(Server.id == c.server_id)
                .values(
                    suspended_at=datetime.now(UTC),
                    suspended_by_user_id=c.owner,
                )
            )
        else:
            await session.execute(
                delete(Membership).where(Membership.id == c.memberships[c.member])
            )
    response = await options(invitation_client, c, cursor=first["next_cursor"])
    assert response.status_code == 404
    assert response.json() == {"detail": "Mention options unavailable"}


async def test_role_options_disappear_after_mass_permission_revocation(
    invitation_client,
    role_edit_community,
    runtime_engine,
):
    c = role_edit_community
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        session.add(RolePermission(role_id=c.default_role_id, permission="mention_everyone"))
    first = (await options(invitation_client, c, kind="role", limit=1)).json()
    assert first["next_cursor"] and first["can_mention_everyone"]
    async with factory.begin() as session:
        await session.execute(
            delete(RolePermission).where(
                RolePermission.role_id == c.default_role_id,
                RolePermission.permission == "mention_everyone",
            )
        )
    response = await options(invitation_client, c, kind="role", cursor=first["next_cursor"])
    assert response.status_code == 200
    assert response.json() == {"options": [], "next_cursor": None, "can_mention_everyone": False}


async def test_foreign_voice_and_missing_channel_are_indistinguishable(
    invitation_client,
    role_edit_community,
):
    c = role_edit_community
    for server_id, channel_id in [
        (uuid4(), c.text_channel),
        (c.server_id, uuid4()),
        (c.server_id, c.voice_channel),
    ]:
        response = await invitation_client.get(
            f"/api/v1/servers/{server_id}/channels/{channel_id}/mention-options?kind=user",
            headers={"X-Discordia-User-Id": str(c.owner)},
        )
        assert response.status_code == 404
        assert response.json() == {"detail": "Mention options unavailable"}
        assert response.headers["Cache-Control"] == "no-store"


async def test_keyset_ties_deleted_anchor_and_bounded_queries(
    invitation_client,
    role_edit_community,
    runtime_engine,
):
    c = role_edit_community
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        instant = datetime.now(UTC)
        members = [
            Membership(server_id=c.server_id, user_id=uuid4(), joined_at=instant) for _ in range(65)
        ]
        session.add_all(members)
        await session.flush()
        session.add_all(
            MembershipRole(
                server_id=c.server_id,
                membership_id=m.id,
                role_id=c.default_role_id,
            )
            for m in members
        )
    statements = []

    def capture(connection, cursor, statement, parameters, context, executemany):
        statements.append(statement)

    event.listen(runtime_engine.sync_engine, "before_cursor_execute", capture)
    try:
        first = await options(invitation_client, c, actor=c.owner, limit=50)
    finally:
        event.remove(runtime_engine.sync_engine, "before_cursor_execute", capture)
    assert first.status_code == 200
    body = first.json()
    assert len(body["options"]) == 50 and body["next_cursor"]
    assert len(statements) == 3
    assert "LIMIT" in statements[-1]
    async with factory.begin() as session:
        await session.execute(
            delete(Membership).where(
                Membership.server_id == c.server_id,
                Membership.user_id == UUID(body["options"][-1]["target_id"]),
            )
        )
    second = await options(
        invitation_client, c, actor=c.owner, limit=50, cursor=body["next_cursor"]
    )
    assert second.status_code == 200
    second_body = second.json()
    assert len(second_body["options"]) == 20 and second_body["next_cursor"] is None
    assert not {row["target_id"] for row in body["options"]}.intersection(
        row["target_id"] for row in second_body["options"]
    )


async def test_rejoined_member_cannot_reuse_previous_incarnation_cursor(
    invitation_client,
    role_edit_community,
    runtime_engine,
):
    c = role_edit_community
    first = (await options(invitation_client, c, limit=1)).json()
    async with create_session_factory(runtime_engine).begin() as session:
        await session.execute(delete(Membership).where(Membership.id == c.memberships[c.member]))
        member = Membership(server_id=c.server_id, user_id=c.member)
        session.add(member)
        await session.flush()
        session.add(
            MembershipRole(
                server_id=c.server_id,
                membership_id=member.id,
                role_id=c.default_role_id,
            )
        )
    response = await options(invitation_client, c, cursor=first["next_cursor"])
    assert response.status_code == 422
    assert response.json() == {"detail": "Invalid mention options cursor"}
    assert (await options(invitation_client, c)).status_code == 200
