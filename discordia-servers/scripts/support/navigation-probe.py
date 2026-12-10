"""Verify navigation hints through real sessions in an isolated Gateway stack.

The administrative runner owns stack preparation and HTTP/login helpers. This
probe adds only navigation-specific fixtures and assertions. Database writes are
limited to the generated test stack; credentials never appear in assertion output.
"""

import asyncio
import json
import os
import runpy
import sys
import urllib.parse
from pathlib import Path
from uuid import UUID, uuid4

ADMIN = runpy.run_path(str(Path(__file__).with_name("admin-server-list-probe.py")))
STATE = Path("/test-state/navigation-session.json")
ACTORS = {
    "owner": "00000000-0000-4000-8000-000000000275",
    "moderator": "00000000-0000-4000-8000-000000000276",
    "member": "00000000-0000-4000-8000-000000000277",
    "administrator": "00000000-0000-4000-8000-000000000278",
    "ban_moderator": "00000000-0000-4000-8000-000000000279",
    "role_manager": "00000000-0000-4000-8000-000000000280",
    "unassigned": "00000000-0000-4000-8000-000000000281",
}
request = ADMIN["request"]


async def database():
    """Open only the generated test database with bounded connection/query waits.

    Runtime credentials are passed as separate arguments, never a URL or output.
    The hostname and suffix guards prevent fixture mutation in a development DB.
    """
    import asyncpg

    assert os.environ["DATABASE_HOST"] == "servers-db-test", "Unexpected test database host"
    assert os.environ["DATABASE_NAME"].endswith("_test"), "A test database is required"
    return await asyncpg.connect(
        host=os.environ["DATABASE_HOST"],
        port=int(os.environ["DATABASE_PORT"]),
        database=os.environ["DATABASE_NAME"],
        user=os.environ["DATABASE_USER"],
        password=os.environ["DATABASE_PASSWORD"],
        timeout=10,
        command_timeout=10,
    )


async def seed_roles(connection, server):
    """Create explicit fixture grants inside the membership seeding transaction."""
    roles = {
        name: uuid4()
        for name in (
            "view_channels",
            "manage_messages",
            "administrator",
            "ban_members",
            "manage_roles",
        )
    }
    for position, (permission, role) in enumerate(roles.items(), start=1):
        await connection.execute(
            "INSERT INTO roles (id, server_id, name, hierarchy_position) VALUES ($1,$2,$3,$4)",
            role,
            server,
            permission,
            position,
        )
        await connection.execute(
            "INSERT INTO role_permissions (role_id, permission) VALUES ($1,$2)", role, permission
        )
    return roles


async def seed_members(state):
    """Commit separate visibility/moderation grants without any sending grant."""
    connection = await database()
    server = UUID(state["server_id"])
    state["memberships"] = {}
    try:
        async with connection.transaction():
            roles = await seed_roles(connection, server)
            for actor, grants in (
                ("moderator", ("view_channels", "manage_messages")),
                ("member", ("view_channels",)),
                ("administrator", ("administrator",)),
                ("ban_moderator", ("ban_members",)),
                ("role_manager", ("manage_roles",)),
                ("unassigned", ()),
            ):
                membership = uuid4()
                state["memberships"][actor] = str(membership)
                await connection.execute(
                    "INSERT INTO memberships (id, server_id, user_id) VALUES ($1,$2,$3)",
                    membership,
                    server,
                    UUID(ACTORS[actor]),
                )
                for grant in grants:
                    await connection.execute(
                        "INSERT INTO membership_roles (server_id, membership_id, role_id) "
                        "VALUES ($1,$2,$3)",
                        server,
                        membership,
                        roles[grant],
                    )
        state["moderation_role"] = str(roles["manage_messages"])
        state["ban_role"] = str(roles["ban_members"])
    finally:
        await connection.close()


def bootstrap():
    """Use real login and server creation before private test membership seeding."""
    state = {actor: ADMIN["login"](f"navigation-{actor}@example.test") for actor in ACTORS}
    status, body, _ = request(
        "POST",
        "/api/v1/servers",
        {"name": "Navigation moderation fixture", "request_id": str(uuid4())},
        token=state["owner"],
    )
    assert status == 201, "Navigation fixture creation failed"
    state["server_id"] = body["server"]["id"]
    path = f"/api/v1/servers/{state['server_id']}"
    assert request("GET", path, token=state["member"])[0] == 404, "Nonmember discovered server"
    asyncio.run(seed_members(state))
    STATE.write_text(json.dumps(state))
    STATE.chmod(0o600)


def navigation(state, actor, extra_headers=None):
    """Require the existing navigation contract and caller-specific no-store hint."""
    status, body, headers = request(
        "GET",
        f"/api/v1/servers/{state['server_id']}",
        token=state[actor],
        extra_headers=extra_headers,
    )
    assert status == 200, "Navigation request failed"
    assert headers["Cache-Control"] == "no-store", "Navigation must not be cached"
    assert set(body) == {
        "server",
        "order_version",
        "categories",
        "channels",
        "can_delete_channels",
        "can_manage_messages",
        "can_ban_members",
    }, "Unexpected navigation contract"
    assert isinstance(body["can_manage_messages"], bool), "Moderation hint must be boolean"
    assert isinstance(body["can_ban_members"], bool), "Ban hint must be boolean"
    assert type(body["order_version"]) is str and int(body["order_version"]) > 0
    assert [item["position"] for item in body["categories"]] == list(
        range(len(body["categories"]))
    ), "Category positions are not dense"
    groups = {None: []} | {item["id"]: [] for item in body["categories"]}
    for channel in body["channels"]:
        groups[channel["category_id"]].append(channel["position"])
    assert all(positions == list(range(len(positions))) for positions in groups.values()), (
        "Channel positions are not dense within groups"
    )
    return body


def verify_ordering():
    """Persist real Gateway moves and expose one layout to every current member."""
    state = json.loads(STATE.read_text())
    base = f"/api/v1/servers/{state['server_id']}"
    categories = []
    for name in ("Project Rooms", "Voice Rooms"):
        status, body, _ = request(
            "POST", base + "/categories", {"name": name}, token=state["owner"]
        )
        assert status == 201, "Ordering category fixture creation failed"
        categories.append(body)
    status, channel, _ = request(
        "POST",
        base + "/channels",
        {"name": "announcements", "kind": "text", "category_id": categories[0]["id"]},
        token=state["owner"],
    )
    assert status == 201, "Ordering channel fixture creation failed"

    observed = navigation(state, "owner")
    path = base + "/navigation-order"
    status, category_move, headers = request(
        "PATCH",
        path,
        {
            "resource_type": "category",
            "resource_id": categories[1]["id"],
            "position": 0,
            "order_version": observed["order_version"],
        },
        token=state["owner"],
    )
    assert status == 200 and headers["Cache-Control"] == "no-store"
    stale_status, _, _ = request(
        "PATCH",
        path,
        {
            "resource_type": "category",
            "resource_id": categories[0]["id"],
            "position": 0,
            "order_version": observed["order_version"],
        },
        token=state["owner"],
    )
    assert stale_status == 409, "Stale ordering revision was accepted"
    status, channel_move, _ = request(
        "PATCH",
        path,
        {
            "resource_type": "channel",
            "resource_id": channel["id"],
            "category_id": categories[1]["id"],
            "position": 0,
            "order_version": category_move["order_version"],
        },
        token=state["owner"],
    )
    assert status == 200, "Cross-category channel move failed"

    owner, member = navigation(state, "owner"), navigation(state, "member")
    assert owner["order_version"] == channel_move["order_version"]
    assert owner["categories"] == member["categories"]
    assert owner["channels"] == member["channels"]
    assert [item["id"] for item in owner["categories"]] == [
        categories[1]["id"],
        categories[0]["id"],
    ]
    moved = next(item for item in owner["channels"] if item["id"] == channel["id"])
    assert moved["category_id"] == categories[1]["id"] and moved["position"] == 0
    denied, _, _ = request(
        "PATCH",
        path,
        {
            "resource_type": "category",
            "resource_id": categories[0]["id"],
            "position": 0,
            "order_version": owner["order_version"],
        },
        token=state["member"],
    )
    assert denied == 403, "Member without channel management reordered navigation"


def verify():
    """Distinguish moderation from management and reject forged client identity."""
    state = json.loads(STATE.read_text())
    before = asyncio.run(business_state(state))
    path = f"/api/v1/servers/{state['server_id']}"
    for actor in ("owner", "moderator", "administrator"):
        body = navigation(state, actor)
        assert body["can_manage_messages"] is True, "Moderation hint missing"
        assert body["can_delete_channels"] is (actor != "moderator"), "Management hint changed"
    body = navigation(state, "member", {"X-Discordia-User-Id": ACTORS["owner"]})
    assert body["can_manage_messages"] is False, "Forged identity changed caller's hint"
    assert body["can_delete_channels"] is False, "Member unexpectedly manages channels"
    assert request("GET", path)[0] == 401, "Anonymous Gateway navigation was accepted"
    assert (
        request(
            "GET",
            path,
            extra_headers={"X-Discordia-User-Id": ACTORS["owner"]},
            origin="http://servers:8000",
        )[0]
        == 401
    ), "Direct service identity bypass was accepted"
    assert request("GET", f"/api/v1/servers/{uuid4()}", token=state["owner"])[0] == 404, (
        "Missing server was discoverable"
    )
    verify_roster(state)
    assert asyncio.run(business_state(state)) == before, "Reads changed business data"


async def business_state(state):
    """Compare every owned fixture row, including versions and outbox intents."""
    connection = await database()
    result = {}
    try:
        for table in ("servers", "memberships", "roles", "membership_roles", "community_outbox"):
            column = "id" if table == "servers" else "server_id"
            rows = await connection.fetch(
                f"SELECT to_jsonb(t)::text FROM {table} t WHERE {column}=$1 "
                "ORDER BY to_jsonb(t)::text",
                UUID(state["server_id"]),
            )
            result[table] = [row[0] for row in rows]
        rows = await connection.fetch(
            "SELECT to_jsonb(p)::text FROM role_permissions p WHERE role_id IN "
            "(SELECT id FROM roles WHERE server_id=$1) ORDER BY to_jsonb(p)::text",
            UUID(state["server_id"]),
        )
        result["role_permissions"] = [row[0] for row in rows]
        return result
    finally:
        await connection.close()


def roster(state, actor, cursor=None):
    """Require only bounded identity references through the actual Gateway."""
    query = {"limit": 2}
    if cursor is not None:
        query["cursor"] = cursor
    path = f"/api/v1/servers/{state['server_id']}/members?" + urllib.parse.urlencode(query)
    status, page, headers = request("GET", path, token=state[actor])
    assert status == 200, "Authorized roster read failed"
    assert headers["Cache-Control"] == "no-store", "Roster must not be cached"
    assert set(page) == {"server_id", "access_version", "members", "next_cursor"}
    assert type(page["access_version"]) is str and int(page["access_version"]) > 0
    assert len(page["members"]) <= 2
    assert all(set(m) == {"membership_id", "user_id"} for m in page["members"])
    return page


def verify_roster(state):
    """Keep ban selection independent from privileged role/permission disclosure."""
    base = f"/api/v1/servers/{state['server_id']}"
    for actor in ACTORS:
        hint = navigation(state, actor)["can_ban_members"]
        assert hint is (actor in {"owner", "administrator", "ban_moderator"})
        if actor in {"owner", "administrator", "role_manager", "ban_moderator"}:
            cursor, members, pages = None, [], 0
            while True:
                page = roster(state, actor, cursor)
                members.extend(page["members"])
                pages += 1
                assert pages < 10, "Roster continuation did not terminate"
                cursor = page["next_cursor"]
                if cursor is None:
                    break
            assert {m["user_id"] for m in members} == set(ACTORS.values())
            assert len(members) == len(ACTORS), "Roster duplicated a current member"
        else:
            assert_denial(state, actor, base + "/members?cursor=invalid", 403)
        target = state["memberships"]["unassigned"]
        path = base + f"/members/{target}/roles"
        if actor in {"owner", "administrator", "role_manager"}:
            status, body, headers = request("GET", path, token=state[actor])
            assert status == 200 and body["assigned_role_ids"] == []
            assert headers["Cache-Control"] == "no-store"
        else:
            assert_denial(state, actor, path + "?cursor=invalid", 403)
    state["ban_cursor"] = roster(state, "ban_moderator")["next_cursor"]
    assert_denial(state, "ban_moderator", base + f"/members/{uuid4()}/roles?cursor=invalid", 403)
    assert_denial(state, "ban_moderator", base + f"/roles/{uuid4()}/members", 403)
    assert_denial(state, "ban_moderator", base + "/members?cursor=invalid", 422)
    STATE.write_text(json.dumps(state))


def assert_denial(state, actor, path, expected):
    """Check safe Servers errors without printing sessions or response payloads."""
    status, body, headers = request("GET", path, token=state[actor])
    assert status == expected, "Unexpected moderation read denial"
    assert set(body) == {"detail"}, "Unexpected denial envelope"
    if expected == 403:
        assert body["detail"] == "Missing required permission"
    elif expected == 404:
        assert body["detail"] == "Server not found"
    assert headers["Cache-Control"] == "no-store", "Denied read must not be cached"


async def revoke(state):
    """Remove this fixture's moderation grant and observe the next public read."""
    connection = await database()
    try:
        await connection.execute(
            "DELETE FROM role_permissions WHERE role_id=$1 AND permission='manage_messages'",
            UUID(state["moderation_role"]),
        )
    finally:
        await connection.close()


def revoked():
    """A valid session must not preserve a moderation hint after a committed revoke."""
    state = json.loads(STATE.read_text())
    asyncio.run(revoke(state))
    assert navigation(state, "moderator")["can_manage_messages"] is False, "Stale moderation hint"
    verify_ban_revocations(state)


async def change_ban_authority(state, change):
    """Commit controlled fixture changes without touching another stack's data."""
    connection = await database()
    role, membership = UUID(state["ban_role"]), UUID(state["memberships"]["ban_moderator"])
    try:
        async with connection.transaction():
            if change == "grant":
                await connection.execute("DELETE FROM role_permissions WHERE role_id=$1", role)
            elif change == "assignment":
                await connection.execute(
                    "INSERT INTO role_permissions (role_id,permission) VALUES ($1,'ban_members')",
                    role,
                )
                await connection.execute(
                    "DELETE FROM membership_roles WHERE membership_id=$1", membership
                )
            else:
                await connection.execute("DELETE FROM memberships WHERE id=$1", membership)
    finally:
        await connection.close()


def verify_ban_revocations(state):
    """Fresh reads lose authority after grant, assignment, and membership removal."""
    base = f"/api/v1/servers/{state['server_id']}"
    for change in ("grant", "assignment", "membership"):
        asyncio.run(change_ban_authority(state, change))
        before = asyncio.run(business_state(state))
        status = 404 if change == "membership" else 403
        cursor = urllib.parse.quote(state["ban_cursor"])
        assert_denial(state, "ban_moderator", base + "/members?cursor=" + cursor, status)
        if change == "membership":
            assert_denial(state, "ban_moderator", base, 404)
        else:
            assert navigation(state, "ban_moderator")["can_ban_members"] is False
        assert asyncio.run(business_state(state)) == before, "Denied reads changed business data"


if __name__ == "__main__":
    action = sys.argv[1]
    if action == "bootstrap":
        bootstrap()
    elif action == "verify":
        verify()
    elif action == "ordering":
        verify_ordering()
    elif action == "revoked":
        revoked()
    else:
        raise ValueError("Unknown navigation assertion action")
