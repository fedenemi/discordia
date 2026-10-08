"""Gateway assignment assertions with private sessions and disposable database evidence.

Reuse existing catalog login/HTTP and isolation checks. Only this runner's test
database is inspected; no application internals, test endpoint, or credential
output is needed. Fresh internal decisions are authenticated at the existing
service boundary rather than inferred from member navigation hints.
"""

import asyncio
import json
import os
import runpy
import sys
from datetime import datetime
from pathlib import Path
from uuid import UUID

CATALOG = runpy.run_path(str(Path(__file__).with_name("role-catalog-probe.py")))
STATE = CATALOG["STATE"]
request = CATALOG["request"]
servers_result = CATALOG["servers_result"]
MEMBER = "00000000-0000-4000-8000-000000000175"
TARGET = "00000000-0000-4000-8000-000000001175"
SECOND_TARGET = "00000000-0000-4000-8000-000000001180"
SECOND_USER = "00000000-0000-4000-8000-000000000180"
MANAGEMENT = "00000000-0000-4000-8000-000000002182"
OVERLAP = "00000000-0000-4000-8000-000000003182"
EMPTY = "00000000-0000-4000-8000-000000004182"
FIELDS = {"server_id", "membership_id", "role_id", "assigned", "access_version"}


def contexts(arguments):
    filename, repository, project, infra = arguments
    document = json.loads(Path(filename).read_text())
    services = document["services"]
    for owner in ("users", "gateway"):
        expected = (Path(infra).parent / f"discordia-{owner}").resolve()
        for name, service in services.items():
            if "build" in service and name.startswith(owner):
                actual = Path(service["build"]["context"]).resolve()
                assert actual == expected, "Unexpected dependency build context"
                service["build"]["context"] = str(expected)
    Path(filename).write_text(json.dumps(document))
    CATALOG["contexts"]([filename, repository, project])


async def read_state(server_id):
    """Read bounded disposable fixture state without constructing credential-bearing URLs."""
    import asyncpg

    assert os.environ["DATABASE_NAME"].endswith("_test"), "Runner requires a test database"
    connection = await asyncpg.connect(
        host=os.environ["DATABASE_HOST"],
        port=int(os.environ["DATABASE_PORT"]),
        database=os.environ["DATABASE_NAME"],
        user=os.environ["DATABASE_USER"],
        password=os.environ["DATABASE_PASSWORD"],
        timeout=10,
        command_timeout=10,
    )
    try:
        server = dict(
            await connection.fetchrow(
                "SELECT access_version, default_role_id FROM servers WHERE id = $1", UUID(server_id)
            )
        )
        queries = {
            "assignments": "SELECT membership_id, role_id, assigned_by_user_id, assigned_at "
            "FROM membership_roles WHERE server_id = $1 ORDER BY membership_id, role_id",
            "roles": "SELECT id, name, hierarchy_position, version FROM roles "
            "WHERE server_id = $1 ORDER BY id",
            "grants": "SELECT role_id, permission FROM role_permissions JOIN roles "
            "ON roles.id = role_permissions.role_id WHERE server_id = $1 "
            "ORDER BY role_id, permission",
            "memberships": "SELECT id, user_id, joined_at FROM memberships "
            "WHERE server_id = $1 ORDER BY id",
            "events": "SELECT id, event_type, server_id, access_version, payload, created_at, "
            "published_at, failed_at, attempt_count FROM community_outbox "
            "WHERE server_id = $1 ORDER BY access_version, id",
            "channels": "SELECT id, kind FROM channels WHERE server_id = $1 ORDER BY kind, id",
        }
        for key, query in queries.items():
            server[key] = [dict(row) for row in await connection.fetch(query, UUID(server_id))]
        for event in server["events"]:
            event["payload"] = json.loads(event["payload"])
        return server
    finally:
        await connection.close()


def snapshot(state):
    return asyncio.run(read_state(state["server_id"]))


def resource(state, role):
    return f"/api/v1/servers/{state['server_id']}/members/{TARGET}/roles/{role}"


def mutate(state, role, method="PUT", actor="owner"):
    before = snapshot(state)
    body = servers_result(request(method, resource(state, role), token=state[actor]), 200)
    after = snapshot(state)
    assert set(body) == FIELDS, "Unexpected assignment response shape"
    assert body["server_id"] == state["server_id"] and body["membership_id"] == TARGET
    assert body["role_id"] == role and body["assigned"] is (method == "PUT")
    assert type(body["access_version"]) is int and body["access_version"] == after["access_version"]

    def pair(row):
        return str(row["membership_id"]) == TARGET and str(row["role_id"]) == role

    was_present = any(pair(row) for row in before["assignments"])
    changed = was_present != (method == "PUT")
    assert after["access_version"] == before["access_version"] + int(changed)
    for key in ("roles", "grants", "memberships", "default_role_id", "channels"):
        assert after[key] == before[key], "Assignment changed unrelated state"
    assert [r for r in after["assignments"] if not pair(r)] == [
        r for r in before["assignments"] if not pair(r)
    ], "Assignment changed another pair"
    assert any(pair(row) for row in after["assignments"]) is (method == "PUT")
    if not changed:
        assert after == before, "Checked no-op rewrote audit, counter or intent"
    else:
        assert after["events"][:-1] == before["events"]
        assert len(after["events"]) == len(before["events"]) + 1
        event = after["events"][-1]
        assert event["event_type"] == "servers.permissions_changed.v1"
        assert event["server_id"] == UUID(state["server_id"])
        assert event["access_version"] == after["access_version"]
        assert event["published_at"] is None and event["failed_at"] is None
        assert event["attempt_count"] == 0
        payload = event["payload"]
        assert set(payload) == {"server_id", "access_version", "actor_id", "changed_at"}
        actor_id = CATALOG["OWNER"] if actor == "owner" else MEMBER
        assert payload["actor_id"] == actor_id and payload["server_id"] == state["server_id"]
        assert type(payload["access_version"]) is int
        assert payload["access_version"] == event["access_version"]
        timestamp = payload["changed_at"]
        assert timestamp.endswith("Z")
        assert datetime.fromisoformat(timestamp).isoformat().replace("+00:00", "Z") == timestamp
        if method == "PUT":
            assigned = next(row for row in after["assignments"] if pair(row))
            assert str(assigned["assigned_by_user_id"]) == actor_id
        assert snapshot(state) == after, "Stored intent identity was unstable"
    return after


def access(state, persisted, kind, permission, allowed):
    channel = next(row for row in persisted["channels"] if row["kind"] == kind)
    status, body, _ = request(
        "POST",
        "/internal/v1/channel-access-decisions",
        {
            "user_id": MEMBER,
            "server_id": state["server_id"],
            "channel_id": str(channel["id"]),
            "permission": permission,
        },
        extra_headers={
            os.environ["INTERNAL_SERVICE_AUTH_HEADER"]: os.environ["INTERNAL_SERVICE_CREDENTIAL"]
        },
        origin="http://servers:8000",
    )
    assert status == (200 if allowed else 404), "Fresh access status mismatch"
    if allowed:
        assert body["allowed"] is True and body["membership_id"] == TARGET
        assert body["access_version"] == persisted["access_version"]
        assert body["text_channel"] is (kind == "text")
    else:
        assert body == {"allowed": False}, "Internal denial leaked scope"


def deny(state, role, actor, method="PUT", forged=None):
    before = snapshot(state)
    servers_result(
        request(method, resource(state, role), token=state[actor], extra_headers=forged),
        404 if actor == "outsider" else 403,
        {"detail": "Server not found" if actor == "outsider" else "Missing required permission"},
    )
    assert snapshot(state) == before, "Denied command mutated persistence"


def list_members(state, role, actor="owner", query="", expected=None):
    """Observe a fresh Gateway read and prove it writes no disposable owned state."""
    before = snapshot(state)
    path = f"/api/v1/servers/{state['server_id']}/roles/{role}/members{query}"
    body = servers_result(request("GET", path, token=state[actor]), 200, expected)
    assert set(body) == {"members", "next_cursor"}, "Unexpected listing envelope"
    assert all(set(item) == {"membership_id", "user_id"} for item in body["members"])
    assert snapshot(state) == before, "Enumeration changed assignments, counters or outbox"
    return body


def deny_listing(state, role, actor="member", forged=None, query=""):
    before = snapshot(state)
    path = f"/api/v1/servers/{state['server_id']}/roles/{role}/members{query}"
    servers_result(
        request("GET", path, token=state[actor], extra_headers=forged),
        404 if actor == "outsider" else 403,
        {"detail": "Server not found" if actor == "outsider" else "Missing required permission"},
    )
    assert snapshot(state) == before, "Denied enumeration changed persistence"


def verify_continuation(state, role):
    """Use public assignment to make two references and a bounded final continuation."""
    second = f"/api/v1/servers/{state['server_id']}/members/{SECOND_TARGET}/roles/{role}"
    servers_result(request("PUT", second, token=state["owner"]), 200)
    first = list_members(
        state,
        role,
        query="?limit=1",
        expected={"members": [{"membership_id": TARGET, "user_id": MEMBER}], "next_cursor": TARGET},
    )
    list_members(
        state,
        role,
        query=f"?limit=1&cursor={first['next_cursor']}",
        expected={
            "members": [{"membership_id": SECOND_TARGET, "user_id": SECOND_USER}],
            "next_cursor": None,
        },
    )
    servers_result(request("DELETE", second, token=state["owner"]), 200)


def verify():
    state = json.loads(STATE.read_text())
    path = f"/api/v1/servers/{state['server_id']}/roles"
    created = servers_result(
        request("POST", path, {"name": "Assignment Gateway role"}, state["owner"]), 201
    )
    CATALOG["role_object"](created, state)
    assert created["is_default"] is False
    page = servers_result(request("GET", path, token=state["member"]), 200)
    assert created in page["roles"], "Created role absent from catalog"
    role = created["id"]
    list_members(state, role, expected={"members": [], "next_cursor": None})
    deny_listing(state, role)
    deny_listing(state, role, "outsider")
    deny_listing(
        state,
        role,
        forged={"X-Discordia-User-Id": CATALOG["OWNER"], "X-Discordia-Is-Staff": "true"},
    )
    for method in ("PUT", "DELETE"):
        deny(state, role, "member", method)
        deny(state, role, "outsider", method)
        deny(
            state,
            role,
            "member",
            method,
            {"X-Discordia-User-Id": CATALOG["OWNER"], "X-Discordia-Is-Staff": "true"},
        )
    before = snapshot(state)
    access(state, before, "text", "send_messages", False)
    access(state, before, "voice", "connect_voice", False)
    current = mutate(state, role)
    assert mutate(state, role) == current
    list_members(
        state,
        role,
        expected={"members": [{"membership_id": TARGET, "user_id": MEMBER}], "next_cursor": None},
    )
    verify_continuation(state, role)
    current = snapshot(state)
    access(state, current, "text", "send_messages", True)
    access(state, current, "voice", "connect_voice", True)
    current = mutate(state, OVERLAP)
    current = mutate(state, role, "DELETE")
    assert mutate(state, role, "DELETE") == current
    list_members(state, role, expected={"members": [], "next_cursor": None})
    access(state, current, "text", "send_messages", True)
    access(state, current, "text", "manage_messages", True)
    access(state, current, "voice", "connect_voice", False)
    current = mutate(state, OVERLAP, "DELETE")
    access(state, current, "text", "send_messages", False)
    current = mutate(state, MANAGEMENT)
    # Member has only manage_roles now and may enumerate the stronger baseline role.
    list_members(state, role, "member", expected={"members": [], "next_cursor": None})
    current = mutate(state, EMPTY, actor="member")
    assert mutate(state, EMPTY, actor="member") == current
    mutate(state, MANAGEMENT, "DELETE")
    deny_listing(state, EMPTY, query=f"?cursor={TARGET}")
    deny(state, EMPTY, "member")  # Even a duplicate grant needs current authority.
    deny(state, role, "member", "DELETE")
    print("Gateway assignment, enumeration, continuation, intent and privilege checks passed.")


def revoked():
    state = json.loads(STATE.read_text())
    status, _, _ = request(
        "DELETE",
        "/api/v1/users/sessions/current",
        {"refresh_token": state["member_refresh"]},
        token=state["member"],
    )
    assert status == 204, "Native logout failed"
    before = snapshot(state)
    for method in ("PUT", "DELETE"):
        status, body, _ = request(method, resource(state, EMPTY), token=state["member"])
        assert status == 401 and body["code"] == "invalid_session", "Revoked session accepted"
    status, body, _ = request(
        "GET", f"/api/v1/servers/{state['server_id']}/roles/{EMPTY}/members", token=state["member"]
    )
    assert status == 401 and body["code"] == "invalid_session", "Revoked listing session accepted"
    assert snapshot(state) == before, "Rejected session changed state"


if __name__ == "__main__":
    action = sys.argv[1]
    if action == "contexts":
        contexts(sys.argv[2:])
    elif action == "bootstrap":
        CATALOG["bootstrap"]()
    elif action == "verify":
        verify()
    elif action == "revoked":
        revoked()
    else:
        raise ValueError("Unknown member role assertion action")
