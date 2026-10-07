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
from pathlib import Path
from uuid import UUID, uuid4

ADMIN = runpy.run_path(str(Path(__file__).with_name("admin-server-list-probe.py")))
STATE = Path("/test-state/navigation-session.json")
ACTORS = {
    "owner": "00000000-0000-4000-8000-000000000275",
    "moderator": "00000000-0000-4000-8000-000000000276",
    "member": "00000000-0000-4000-8000-000000000277",
    "administrator": "00000000-0000-4000-8000-000000000278",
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


async def seed_members(state):
    """Commit separate visibility/moderation grants without any sending grant."""
    connection = await database()
    server = UUID(state["server_id"])
    roles = {name: uuid4() for name in ("view_channels", "manage_messages", "administrator")}
    try:
        async with connection.transaction():
            for position, (permission, role) in enumerate(roles.items(), start=1):
                await connection.execute(
                    "INSERT INTO roles (id, server_id, name, hierarchy_position) "
                    "VALUES ($1,$2,$3,$4)",
                    role,
                    server,
                    permission,
                    position,
                )
                await connection.execute(
                    "INSERT INTO role_permissions (role_id, permission) VALUES ($1,$2)",
                    role,
                    permission,
                )
            for actor, grants in (
                ("moderator", ("view_channels", "manage_messages")),
                ("member", ("view_channels",)),
                ("administrator", ("administrator",)),
            ):
                membership = uuid4()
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
        "categories",
        "channels",
        "can_delete_channels",
        "can_manage_messages",
    }, "Unexpected navigation contract"
    assert isinstance(body["can_manage_messages"], bool), "Moderation hint must be boolean"
    return body


def verify():
    """Distinguish moderation from management and reject forged client identity."""
    state = json.loads(STATE.read_text())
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


if __name__ == "__main__":
    action = sys.argv[1]
    if action == "bootstrap":
        bootstrap()
    elif action == "verify":
        verify()
    elif action == "revoked":
        revoked()
    else:
        raise ValueError("Unknown navigation assertion action")
