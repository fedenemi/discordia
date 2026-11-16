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
    rows = [row for row in rows if row["event"] == "server.role.created"]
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


async def _live(runtime_engine, server_id):
    async with create_session_factory(runtime_engine)() as session:
        rows = (
            await session.scalars(
                select(CommunityOutbox.payload).where(
                    CommunityOutbox.server_id == server_id,
                    CommunityOutbox.event_type == "servers.live_dispatch.v1",
                )
            )
        ).all()
    return sorted((row for row in rows if "seq" in row), key=lambda row: int(row["seq"]))


async def test_every_role_mutation_records_one_ordered_event_with_the_new_state(
    assignment_client, role_community, runtime_engine
):
    c = role_community
    owner = identity(c.owner)
    roles = f"/api/v1/servers/{c.server_id}/roles"
    created = (await assignment_client.post(roles, json={"name": "Live"}, headers=owner)).json()
    role_id = created["id"]
    replaced = await assignment_client.put(
        f"{roles}/{role_id}/permissions",
        json={"permissions": ["view_channels"], "version": created["version"]},
        headers=owner,
    )
    assert replaced.status_code == 200, replaced.text
    membership = c.memberships[c.member]
    member_role = f"/api/v1/servers/{c.server_id}/members/{membership}/roles/{role_id}"
    assigned = await assignment_client.put(member_role, headers=owner)
    assert assigned.status_code == 200, assigned.text
    # A repeated assignment changes nothing and must not record another event.
    assert (await assignment_client.put(member_role, headers=owner)).status_code == 200
    reordered = await assignment_client.put(
        f"{roles}/order",
        json={
            "role_id": role_id,
            "before_role_id": str(c.roles["Manager"]),
            "access_version": str(assigned.json()["access_version"]),
        },
        headers=owner,
    )
    assert reordered.status_code == 200, reordered.text
    default = f"/api/v1/servers/{c.server_id}/default-role"
    selected = await assignment_client.put(default, json={"role_id": role_id}, headers=owner)
    assert selected.status_code == 200, selected.text
    assert (
        await assignment_client.put(default, json={"role_id": role_id}, headers=owner)
    ).status_code == 200
    restored = await assignment_client.put(
        default, json={"role_id": str(c.default_role_id)}, headers=owner
    )
    assert restored.status_code == 200
    deleted = await assignment_client.request(
        "DELETE",
        f"{roles}/{role_id}",
        json={"version": reordered.json()["role"]["version"]},
        headers=owner,
    )
    assert deleted.status_code == 204, deleted.text

    events = await _live(runtime_engine, c.server_id)
    assert [event["event"] for event in events] == [
        "server.role.created",
        "server.role.updated",
        "server.member.roles_updated",
        "server.role.reordered",
        "server.default_role.selected",
        "server.default_role.selected",
        "server.role.deleted",
    ]
    assert [event["seq"] for event in events] == [str(number) for number in range(2, 9)]
    assert all(event["audience"] == {"kind": "server_members"} for event in events)
    updated, member, order, first_default, second_default, removed = (
        event["data"] for event in events[1:]
    )
    assert updated["role"] == replaced.json()
    assert int(updated["access_version"]) == int(member["access_version"]) - 1
    assert member["user_id"] == str(c.member) and member["membership_id"] == str(membership)
    assert role_id in member["role_ids"] and str(c.default_role_id) in member["role_ids"]
    assert member["access_version"] == str(assigned.json()["access_version"])
    moved = {item["id"]: item for item in order["roles"]}
    assert moved[role_id]["hierarchy_position"] == reordered.json()["role"]["hierarchy_position"]
    assert moved[role_id]["version"] == reordered.json()["role"]["version"]
    assert order["access_version"] == reordered.json()["access_version"]
    assert first_default == {"role_id": role_id}
    assert second_default == {"role_id": str(c.default_role_id)}
    assert removed["role_id"] == role_id
    assert int(removed["access_version"]) > int(order["access_version"])


async def test_channel_tree_changes_announce_navigation_without_naming_channels(
    assignment_client, role_community, live_events
):
    c = role_community
    owner = identity(c.owner)
    base = f"/api/v1/servers/{c.server_id}"
    category = await assignment_client.post(
        f"{base}/categories", json={"name": "Estudio"}, headers=owner
    )
    assert category.status_code == 201, category.text
    channel = await assignment_client.post(
        f"{base}/channels",
        json={"name": "apuntes", "kind": "text", "category_id": category.json()["id"]},
        headers=owner,
    )
    assert channel.status_code == 201, channel.text
    channel_id = channel.json()["id"]
    renamed = await assignment_client.patch(
        f"{base}/channels/{channel_id}",
        json={"name": "resumenes", "version": channel.json()["version"]},
        headers=owner,
    )
    assert renamed.status_code == 200, renamed.text
    # Moving the only channel of its category to its own position changes nothing.
    unchanged = await assignment_client.patch(
        f"{base}/navigation-order",
        json={
            "resource_type": "channel",
            "resource_id": channel_id,
            "category_id": category.json()["id"],
            "position": 0,
            "order_version": renamed.json()["order_version"],
        },
        headers=owner,
    )
    assert unchanged.status_code == 200, unchanged.text
    refused = await assignment_client.post(
        f"{base}/channels", json={"name": "no", "kind": "text"}, headers=identity(c.member)
    )
    assert refused.status_code == 403
    deleted = await assignment_client.request(
        "DELETE",
        f"{base}/channels/{channel_id}",
        json={"confirm_channel_name": "resumenes"},
        headers=owner,
    )
    assert deleted.status_code in (200, 202), deleted.text

    events = [row.payload for row in await live_events(c.server_id)]
    assert [event["event"] for event in events] == ["server.navigation.changed"] * 4
    assert [event["seq"] for event in events] == ["2", "3", "4", "5"]
    assert all(event["audience"] == {"kind": "server_members"} for event in events)
    assert all(set(event["data"]) == {"order_version"} for event in events)
    assert events[1]["data"]["order_version"] == channel.json()["order_version"]


async def _all_live(runtime_engine, server_id):
    """Read every live row for a server, including user-addressed ones without a sequence."""
    async with create_session_factory(runtime_engine)() as session:
        rows = (
            await session.scalars(
                select(CommunityOutbox.payload)
                .where(
                    CommunityOutbox.server_id == server_id,
                    CommunityOutbox.event_type == "servers.live_dispatch.v1",
                )
                .order_by(CommunityOutbox.created_at, CommunityOutbox.id)
            )
        ).all()
    return rows


async def test_leaving_announces_to_members_and_to_the_departed_users_devices(
    assignment_client, role_community, runtime_engine
):
    c = role_community
    left = await assignment_client.delete(
        f"/api/v1/servers/{c.server_id}/membership/{c.memberships[c.member]}",
        headers=identity(c.member),
    )
    assert left.status_code in (200, 204), left.text
    rows = await _all_live(runtime_engine, c.server_id)
    # Creating the fixture server already told the owner's devices they joined it.
    assert rows[0] == {
        "audience": {"kind": "users", "user_ids": [str(c.owner)]},
        "event": "server.joined",
        "data": {"server_id": str(c.server_id)},
    }
    by_event = {row["event"]: row for row in rows[1:]}
    assert set(by_event) == {"server.member.removed", "server.left"}
    removed = by_event["server.member.removed"]
    assert removed["audience"] == {"kind": "server_members"}
    assert removed["seq"] == "2" and removed["server_id"] == str(c.server_id)
    assert removed["data"] == {
        "user_id": str(c.member),
        "membership_id": str(c.memberships[c.member]),
    }
    own = by_event["server.left"]
    assert own["audience"] == {"kind": "users", "user_ids": [str(c.member)]}
    assert own["data"] == {"server_id": str(c.server_id)}
    assert "seq" not in own and "server_id" not in own


async def test_kick_records_the_same_pair_once(assignment_client, role_community, runtime_engine):
    c = role_community
    kicked = await assignment_client.delete(
        f"/api/v1/servers/{c.server_id}/members/{c.memberships[c.member]}",
        headers=identity(c.owner),
    )
    assert kicked.status_code in (200, 204), kicked.text
    rows = await _all_live(runtime_engine, c.server_id)
    assert sorted(row["event"] for row in rows[1:]) == ["server.left", "server.member.removed"]
