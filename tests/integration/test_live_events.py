"""Live sequence ordering and delivery-time audience decisions in PostgreSQL."""

from uuid import uuid4

import pytest
from sqlalchemy import select, update

from app.db.session import create_session_factory
from app.modules.community.models import Channel, CommunityOutbox, Server

pytestmark = pytest.mark.integration
SCOPES = "/internal/v1/user-server-scopes"
AUDIENCE = "/internal/v1/server-audience-decisions"


def identity(actor):
    return {"X-Discordia-User-Id": str(actor), "X-Discordia-Is-Staff": "false"}


def credential(settings):
    return {settings.service_auth_header: settings.service_credential.get_secret_value()}


async def test_role_creations_advance_one_committed_sequence_and_roll_back_with_the_role(
    assignment_client, role_community, runtime_engine
):
    c = role_community
    for name in ["First", "Second"]:
        created = await assignment_client.post(
            f"/api/v1/servers/{c.server_id}/roles", json={"name": name}, headers=identity(c.owner)
        )
        assert created.status_code == 201
    refused = await assignment_client.post(
        f"/api/v1/servers/{c.server_id}/roles", json={"name": "Nope"}, headers=identity(c.member)
    )
    assert refused.status_code == 403
    async with create_session_factory(runtime_engine)() as session:
        server = await session.get(Server, c.server_id)
        rows = (
            await session.scalars(
                select(CommunityOutbox.payload)
                .where(
                    CommunityOutbox.server_id == c.server_id,
                    CommunityOutbox.event_type == "servers.live_dispatch.v1",
                )
                .order_by(CommunityOutbox.created_at)
            )
        ).all()
    assert server.live_seq == 3
    assert sorted(row["seq"] for row in rows) == ["2", "3"]
    assert {row["data"]["role"]["name"] for row in rows} == {"First", "Second"}


async def test_scopes_list_only_active_memberships_and_require_the_credential(
    assignment_client, assignment_internal_settings, role_community, runtime_engine
):
    c = role_community
    headers = credential(assignment_internal_settings)
    assert (
        await assignment_client.post(SCOPES, json={"user_id": str(c.member)})
    ).status_code == 401
    member = await assignment_client.post(SCOPES, json={"user_id": str(c.member)}, headers=headers)
    assert member.status_code == 200 and member.headers["Cache-Control"] == "no-store"
    assert member.json() == {
        "servers": [
            {
                "server_id": str(c.server_id),
                "membership_id": str(c.memberships[c.member]),
                "live_seq": "1",
            }
        ]
    }
    outsider = await assignment_client.post(
        SCOPES, json={"user_id": str(c.outsider)}, headers=headers
    )
    assert outsider.json() == {"servers": []}
    async with create_session_factory(runtime_engine).begin() as session:
        await session.execute(
            update(Server)
            .where(Server.id == c.server_id)
            .values(suspended_at=Server.created_at, suspended_by_user_id=uuid4())
        )
    suspended = await assignment_client.post(
        SCOPES, json={"user_id": str(c.member)}, headers=headers
    )
    assert suspended.json() == {"servers": []}


async def test_permission_audience_selects_owner_administrator_and_explicit_grant_only(
    assignment_client, assignment_internal_settings, role_community
):
    c = role_community
    everyone = [c.owner, c.member, c.manager, c.administrator, c.named_admin, c.outsider]
    response = await assignment_client.post(
        AUDIENCE,
        json={
            "server_id": str(c.server_id),
            "user_ids": [str(user) for user in everyone],
            "permission": "manage_roles",
        },
        headers=credential(assignment_internal_settings),
    )
    assert response.status_code == 200 and response.headers["Cache-Control"] == "no-store"
    assert set(response.json()["allowed_user_ids"]) == {
        str(c.owner),
        str(c.manager),
        str(c.administrator),
    }


async def test_channel_audience_follows_current_view_grant_for_any_channel_kind(
    assignment_client, assignment_internal_settings, role_community, runtime_engine
):
    c = role_community
    async with create_session_factory(runtime_engine)() as session:
        channel_id = await session.scalar(
            select(Channel.id).where(Channel.server_id == c.server_id, Channel.kind == "voice")
        )
    response = await assignment_client.post(
        AUDIENCE,
        json={
            "server_id": str(c.server_id),
            "user_ids": [str(c.owner), str(c.member), str(c.named_admin), str(c.outsider)],
            "channel_id": str(channel_id),
        },
        headers=credential(assignment_internal_settings),
    )
    # The default role grants view_channels; the grantless "Admin" role does not.
    assert set(response.json()["allowed_user_ids"]) == {str(c.owner), str(c.member)}


@pytest.mark.parametrize(
    "selector",
    [{}, {"permission": "ban_members", "channel_id": str(uuid4())}, {"permission": "speak"}],
)
async def test_audience_rejects_missing_ambiguous_or_unknown_selectors(
    assignment_client, assignment_internal_settings, role_community, selector
):
    response = await assignment_client.post(
        AUDIENCE,
        json={
            "server_id": str(role_community.server_id),
            "user_ids": [str(role_community.owner)],
            **selector,
        },
        headers=credential(assignment_internal_settings),
    )
    assert response.status_code == 422
