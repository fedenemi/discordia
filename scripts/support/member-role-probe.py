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
import subprocess
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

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
MEMBER_FIELDS = {"membership_id", "user_id"}
READ_FIELDS = {
    "server_id",
    "membership_id",
    "user_id",
    "access_version",
    "assigned_role_ids",
    "permission_presentation",
    "next_cursor",
}
ELIGIBILITY = {
    "add_reactions",
    "ban_members",
    "connect_voice",
    "create_invites",
    "manage_channels",
    "manage_messages",
    "manage_roles",
    "send_messages",
    "speak",
    "view_channels",
}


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
    # Build inputs can contain this issue's uncommitted tests/source. Record paths,
    # never diffs or environment values, so the verifier can identify tested inputs.
    for owner, directory in [
        ("servers", Path(repository)),
        ("users", Path(infra).parent / "discordia-users"),
        ("gateway", Path(infra).parent / "discordia-gateway"),
        ("infra", Path(infra)),
    ]:
        revision = subprocess.check_output(
            ["git", "-C", str(directory), "rev-parse", "HEAD"],
            text=True,
            timeout=10,
        ).strip()
        dirty = subprocess.check_output(
            ["git", "-C", str(directory), "status", "--porcelain"],
            text=True,
            timeout=10,
        ).splitlines()
        print(f"{owner} selected revision: {revision}; dirty paths: {json.dumps(dirty)}")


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
                "SELECT access_version, default_role_id, owner_membership_id "
                "FROM servers WHERE id = $1",
                UUID(server_id),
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
            "mutes": "SELECT id, membership_id, created_by_user_id, request_id, reason, "
            "created_at, expires_at, revoked_at, revoked_by_user_id FROM member_mutes "
            "WHERE server_id = $1 ORDER BY id",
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
    for key in ("roles", "grants", "memberships", "default_role_id", "channels", "mutes"):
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
    assert_member_snapshot(state, after)
    return after


def member_path(state, target=None):
    base = f"/api/v1/servers/{state['server_id']}/members"
    return base if target is None else f"{base}/{target}/roles"


def pages(state, target=None, actor="owner", limit=1):
    """Assemble all compatible pages; the terminal page does not include prior IDs."""
    from urllib.parse import urlencode

    accumulated, cursors = [], set()
    query = {"limit": limit}
    while True:
        result = servers_result(
            request(
                "GET",
                member_path(state, target) + "?" + urlencode(query),
                token=state[actor],
            ),
            200,
        )
        expected = {"server_id", "access_version", "members", "next_cursor"}
        assert set(result) == (expected if target is None else READ_FIELDS)
        assert result["server_id"] == state["server_id"]
        version = result["access_version"]
        assert type(version) is str and str(int(version)) == version
        assert 1 <= int(version) <= 2**63 - 1
        accumulated.append(result)
        assert len(accumulated) < 100, "Continuation failed to terminate"
        if result["next_cursor"] is None:
            break
        assert result["next_cursor"] not in cursors
        cursors.add(result["next_cursor"])
        query["cursor"] = result["next_cursor"]
    assert len({p["access_version"] for p in accumulated}) == 1
    return accumulated


def assert_member_snapshot(state, persisted, target=TARGET, actor="owner"):
    """Compare HTTP-derived pages/presentation with independently committed fixtures."""
    before = snapshot(state)
    result = pages(state, target, actor)
    assignments = sorted(
        str(row["role_id"])
        for row in persisted["assignments"]
        if str(row["membership_id"]) == target
    )
    union = sorted(
        {row["permission"] for row in persisted["grants"] if str(row["role_id"]) in assignments}
    )
    assembled = [role for page in result for role in page["assigned_role_ids"]]
    assert assembled == assignments and len(assembled) == len(set(assembled))
    member = next(m for m in persisted["memberships"] if str(m["id"]) == target)
    for page in result:
        assert page["membership_id"] == target and page["user_id"] == str(member["user_id"])
        assert page["access_version"] == str(persisted["access_version"])
        p = page["permission_presentation"]
        assert set(p) == {
            "scope",
            "explicit_grants",
            "is_owner",
            "is_administrator",
            "eligibility",
            "restricted_permissions",
            "mute_expires_at",
            "evaluated_at",
        }
        assert p["scope"] == "server" and p["explicit_grants"] == union
        assert p["is_owner"] is (target == str(persisted["owner_membership_id"]))
        assert p["is_administrator"] is ("administrator" in union)
        assert set(p["eligibility"]) == ELIGIBILITY
        evaluated = datetime.fromisoformat(p["evaluated_at"])
        active = [
            m
            for m in persisted["mutes"]
            if str(m["membership_id"]) == target
            and m["revoked_at"] is None
            and m["expires_at"] > evaluated
        ]
        assert p["restricted_permissions"] == (["send_messages", "speak"] if active else [])
        if active:
            assert datetime.fromisoformat(p["mute_expires_at"]) == active[0]["expires_at"]
        else:
            assert p["mute_expires_at"] is None
        bypass = p["is_owner"] or p["is_administrator"]
        for permission in ELIGIBILITY:
            expected = bypass or permission in union
            if permission in {
                "send_messages",
                "speak",
                "connect_voice",
                "manage_messages",
                "add_reactions",
            }:
                expected = expected and (bypass or "view_channels" in union)
            if active and permission in {"send_messages", "speak"}:
                expected = False
            assert p["eligibility"][permission] is expected
        assert datetime.fromisoformat(p["evaluated_at"]).utcoffset().total_seconds() == 0
    assert snapshot(state) == before, "Read changed audit, assignment, version or outbox state"
    return result


def verify_reads():
    """Exercise discovery, scopes, grants outside pages and refresh failure through Gateway."""
    from urllib.parse import urlencode

    state = json.loads(STATE.read_text())
    persisted = snapshot(state)
    discovery = pages(state)
    actual = [member for page in discovery for member in page["members"]]
    expected = sorted(persisted["memberships"], key=lambda m: (m["joined_at"], m["id"]))
    assert actual == [
        {"membership_id": str(m["id"]), "user_id": str(m["user_id"])} for m in expected
    ]
    assert all(set(m) == MEMBER_FIELDS for m in actual)
    assert_member_snapshot(state, persisted)
    owner_id = str(persisted["owner_membership_id"])
    owner_read = assert_member_snapshot(state, persisted, owner_id)[0]["permission_presentation"]
    assert owner_read["is_owner"] is True and all(owner_read["eligibility"].values())
    for actor, status, detail in [
        ("member", 403, "Missing required permission"),
        ("outsider", 404, "Server not found"),
    ]:
        for target in (None, str(uuid4())):
            servers_result(
                request(
                    "GET",
                    member_path(state, target) + "?cursor=invalid",
                    token=state[actor],
                    extra_headers={
                        "X-Discordia-User-Id": CATALOG["OWNER"],
                        "X-Discordia-Is-Staff": "true",
                    },
                ),
                status,
                {"detail": detail},
            )
    servers_result(
        request("GET", member_path(state, str(uuid4())), token=state["owner"]),
        404,
        {"detail": "Member not found"},
    )
    status, foreign, _ = request(
        "POST",
        "/api/v1/servers",
        {"name": "Foreign read fixture", "request_id": str(uuid4())},
        token=state["owner"],
    )
    assert status == 201, "Foreign fixture server creation failed"
    assert isinstance(foreign, dict) and isinstance(foreign.get("server"), dict)
    assert {"id", "default_role_id"} <= set(foreign["server"])
    for field in ("id", "default_role_id"):
        assert str(UUID(foreign["server"][field])) == foreign["server"][field]
    foreign_state = {**state, "server_id": foreign["server"]["id"]}
    foreign_member = snapshot(foreign_state)["memberships"][0]["id"]
    servers_result(
        request("GET", member_path(state, str(foreign_member)), token=state["owner"]),
        404,
        {"detail": "Member not found"},
    )
    discovery_cursor = discovery[0]["next_cursor"]
    for selected_state, target in [(foreign_state, None), (state, TARGET)]:
        servers_result(
            request(
                "GET",
                member_path(selected_state, target) + "?" + urlencode({"cursor": discovery_cursor}),
                token=state["owner"],
            ),
            422,
            {"detail": "Invalid member read cursor"},
        )
    for query in ({"limit": 0}, {"limit": 101}, {"cursor": "x" * 513}, {"cursor": "invalid"}):
        response = request("GET", member_path(state) + "?" + urlencode(query), token=state["owner"])
        servers_result(response, 422)

    current = mutate(state, MANAGEMENT)
    current = mutate(state, OVERLAP)
    admin_role = servers_result(
        request(
            "POST",
            f"/api/v1/servers/{state['server_id']}/roles",
            {"name": "Read authority"},
            token=state["owner"],
        ),
        201,
    )
    servers_result(
        request(
            "PUT",
            f"/api/v1/servers/{state['server_id']}/roles/{admin_role['id']}/permissions",
            {"permissions": ["administrator"], "version": admin_role["version"]},
            state["owner"],
        ),
        200,
    )
    admin_member = "00000000-0000-4000-8000-000000001180"
    servers_result(
        request(
            "PUT",
            member_path(state, admin_member) + f"/{admin_role['id']}",
            token=state["owner"],
        ),
        200,
    )
    current = snapshot(state)
    # Reading an administrator's grants does not require the mutation delegation ceiling.
    assert_member_snapshot(state, current, admin_member, actor="member")
    admin_read = assert_member_snapshot(state, current, admin_member)[0]["permission_presentation"]
    assert admin_read["is_administrator"] is True and all(admin_read["eligibility"].values())
    assert_member_snapshot(state, current, actor="stranger")
    mute = servers_result(
        request(
            "POST",
            f"/api/v1/servers/{state['server_id']}/members/{TARGET}/mutes",
            {
                "request_id": str(uuid4()),
                "expires_at": (datetime.now(UTC) + timedelta(hours=1)).isoformat(),
                "reason": "Fixture-only private reason",
            },
            state["owner"],
        ),
        201,
    )
    muted = snapshot(state)
    assert muted["access_version"] == current["access_version"] + 1
    assert_member_snapshot(state, muted)
    servers_result(
        request(
            "DELETE",
            f"/api/v1/servers/{state['server_id']}/members/{TARGET}/mutes/{mute['id']}",
            token=state["owner"],
        ),
        204,
    )
    current = snapshot(state)
    assert_member_snapshot(state, current)
    selected = assert_member_snapshot(state, current, actor="member")
    assert len(selected) >= 2
    assert all(
        p["permission_presentation"]["explicit_grants"]
        == ["manage_messages", "manage_roles", "send_messages", "view_channels"]
        for p in selected
    )
    stale = selected[0]["next_cursor"]
    current = mutate(state, EMPTY, "DELETE")
    servers_result(
        request(
            "GET",
            member_path(state, TARGET) + "?" + urlencode({"cursor": stale}),
            token=state["member"],
        ),
        409,
        {"detail": "Member read version conflict"},
    )
    current = mutate(state, MANAGEMENT, "DELETE")
    servers_result(
        request(
            "GET",
            member_path(state, str(uuid4())) + "?" + urlencode({"cursor": stale}),
            token=state["member"],
        ),
        403,
        {"detail": "Missing required permission"},
    )
    assert_member_snapshot(state, current)

    role = next(row for row in current["roles"] if str(row["id"]) == OVERLAP)
    updated = servers_result(
        request(
            "PUT",
            f"/api/v1/servers/{state['server_id']}/roles/{OVERLAP}/permissions",
            {"permissions": ["manage_messages", "view_channels"], "version": role["version"]},
            state["owner"],
        ),
        200,
    )
    current = snapshot(state)
    assert_member_snapshot(state, current)
    servers_result(
        request(
            "PUT",
            f"/api/v1/servers/{state['server_id']}/roles/{OVERLAP}/permissions",
            {"permissions": ["view_channels", "manage_messages"], "version": updated["version"]},
            state["owner"],
        ),
        200,
    )
    assert snapshot(state) == current
    assert_member_snapshot(state, current)
    # A committed command followed by a rejected refresh remains committed.
    failed = request("GET", member_path(state, TARGET), token="invalid-session-token")
    assert failed[0] == 401 and failed[1]["code"] == "invalid_session"
    assert snapshot(state) == current
    servers_result(
        request(
            "DELETE",
            f"/api/v1/servers/{state['server_id']}/roles/{OVERLAP}",
            {"version": updated["version"]},
            state["owner"],
        ),
        204,
    )
    current = snapshot(state)
    assert_member_snapshot(state, current)
    before_departure = pages(state, limit=2)
    state["old_discovery_cursor"] = before_departure[0]["next_cursor"]
    STATE.write_text(json.dumps(state))
    STATE.chmod(0o600)
    print(
        "Gateway discovery, complete role pages, grant presentation "
        "and refresh reconciliation passed."
    )


def stale_incarnation():
    from urllib.parse import urlencode

    state = json.loads(STATE.read_text())
    before = snapshot(state)
    servers_result(
        request("GET", member_path(state, TARGET), token=state["owner"]),
        404,
        {"detail": "Member not found"},
    )
    replacement = "00000000-0000-4000-8000-000000001277"
    assert_member_snapshot(state, before, replacement)
    servers_result(
        request(
            "GET",
            member_path(state) + "?" + urlencode({"cursor": state["old_discovery_cursor"]}),
            token=state["owner"],
        ),
        422,
        {"detail": "Invalid member read cursor"},
    )
    assert snapshot(state) == before


def unavailable():
    """Session validation failure cannot undo a prior commit or retry a role command."""
    state = json.loads(STATE.read_text())
    before = snapshot(state)
    for target in (None, TARGET):
        status, body, _ = request("GET", member_path(state, target), token=state["owner"])
        assert status == 503 and body["code"] == "session_validation_unavailable"
    assert snapshot(state) == before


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
    for target in (None, TARGET):
        status, body, _ = request("GET", member_path(state, target), token=state["member"])
        assert status == 401 and body["code"] == "invalid_session", "Revoked read session accepted"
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
    elif action == "reads":
        verify_reads()
    elif action == "stale-incarnation":
        stale_incarnation()
    elif action == "unavailable":
        unavailable()
    else:
        raise ValueError("Unknown member role assertion action")
