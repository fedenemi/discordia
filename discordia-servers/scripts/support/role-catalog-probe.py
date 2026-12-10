"""Role acceptance through real native login, Gateway headers and Servers transactions.

This runner imports no application internals. Only disposable fixture state contains
credentials, under a private temporary parent and 0600 file permissions. Assertion
messages contain no tokens, authorization headers or raw credential-bearing bodies.
"""

import json
import os
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime
from pathlib import Path
from uuid import UUID, uuid4

GATEWAY = "http://gateway:8000"
STATE = Path("/test-state/role-session.json")
OWNER = "00000000-0000-4000-8000-000000000174"
BASELINE = ["connect_voice", "create_invites", "send_messages", "speak", "view_channels"]
FIELDS = {"id", "server_id", "name", "permissions", "hierarchy_position", "version", "is_default"}


def fixture_configuration(arguments):
    """Enable real invitation creation only in the generated disposable stack."""
    path = Path(arguments[0])
    config = json.loads(path.read_text())
    config["services"]["servers"]["environment"]["INVITATIONS_LANDING_URL"] = (
        "https://discordia-app.onrender.com/invite"
    )
    path.write_text(json.dumps(config))


def contexts(arguments):
    """Reject shared resource attachments and report only safe build/revision facts."""
    filename, repository, project = arguments
    services = json.loads(Path(filename).read_text())["services"]
    assert Path(services["servers"]["build"]["context"]).resolve() == Path(repository).resolve()
    for name, service in services.items():
        assert not service.get("container_name"), "Shared container names are unsupported"
        for port in service.get("ports", []):
            assert port["published"] == "0" and port["host_ip"] == "127.0.0.1"
        if name in {"users-db-test", "servers-db-test"}:
            assert "/var/lib/postgresql/data" in service.get("tmpfs", [])
            for mount in service.get("volumes", []):
                assert (
                    mount["type"] == "bind"
                    and mount.get("read_only")
                    and mount["target"] == "/docker-entrypoint-initdb.d"
                ), "Database may bind only read-only initialization scripts"
    for owner in ("servers", "users", "gateway"):
        service = services[owner]
        assert service["image"] == f"{project}-{owner}:test"
        path = service["build"]["context"]
        revision = subprocess.check_output(
            ["git", "-C", path, "rev-parse", "HEAD"], text=True, timeout=10
        ).strip()
        # Executed under WSL bash; local repository facts are read with WSL Git.
        print(f"{owner} build context: {path}; revision: {revision}")


def request(method, path, payload=None, token=None, extra_headers=None, origin=GATEWAY):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    headers.update(extra_headers or {})
    body = json.dumps(payload).encode() if payload is not None else None
    operation = urllib.request.Request(origin + path, method=method, data=body, headers=headers)
    try:
        response = urllib.request.urlopen(operation, timeout=15)
    except urllib.error.HTTPError as error:
        response = error
    with response:
        raw = response.read()
        return response.status, json.loads(raw) if raw else None, response.headers


def login(email):
    status, body, _ = request(
        "POST",
        "/api/v1/users/sessions",
        {
            "email": email,
            "password": "role-catalog-test-only-password",
            "refresh_token_delivery": "body",
        },
    )
    assert status == 201, "Fixture login failed"
    assert body.get("access_token") and body.get("refresh_token"), "Native session missing"
    return body


def bootstrap():
    """Obtain real sessions and create the server through its maintained HTTP bootstrap."""
    owner = login("role-owner@example.test")
    member = login("role-member@example.test")
    outsider = login("role-outsider@example.test")
    stranger = login("role-stranger@example.test")
    status, body, _ = request(
        "POST",
        "/api/v1/servers",
        {"name": "Role Gateway fixture", "request_id": str(uuid4())},
        token=owner["access_token"],
    )
    assert status == 201, "Fixture server creation failed"
    state = {
        "owner": owner["access_token"],
        "member": member["access_token"],
        "member_refresh": member["refresh_token"],
        "outsider": outsider["access_token"],
        "stranger": stranger["access_token"],
        "server_id": body["server"]["id"],
        "default_role_id": body["server"]["default_role_id"],
    }
    with open(STATE, "w", opener=lambda path, flags: os.open(path, flags, 0o600)) as output:
        json.dump(state, output)
    STATE.chmod(0o600)


def role_object(role, state):
    assert set(role) == FIELDS, "Unexpected role response fields"
    assert str(UUID(role["id"])) == role["id"]
    assert role["server_id"] == state["server_id"]
    assert role["permissions"] == BASELINE, "Incorrect baseline grants"
    assert type(role["version"]) is int and role["version"] == 1
    assert type(role["hierarchy_position"]) is int and role["hierarchy_position"] >= 0
    assert role["is_default"] == (role["id"] == state["default_role_id"])


def servers_result(result, status, expected=None):
    actual, body, headers = result
    assert actual == status, "Unexpected Servers role status"
    assert headers.get("Cache-Control") == "no-store", "Servers result was cacheable"
    if expected is not None:
        assert body == expected, "Unexpected Servers role body"
    return body


def verify():
    state = json.loads(STATE.read_text())
    path = f"/api/v1/servers/{state['server_id']}/roles"
    for health in ("/livez", "/readyz"):
        assert request("GET", health, origin="http://servers:8000")[0] == 200, "Servers unhealthy"
    page = servers_result(request("GET", path, token=state["member"]), 200)
    assert set(page) == {"roles", "access_version", "next_cursor"}
    assert page["access_version"] == "1" and page["next_cursor"] is None
    assert len(page["roles"]) == 1
    role_object(page["roles"][0], state)
    assert page["roles"][0]["name"] == "Member"
    created = servers_result(
        request("POST", path, {"name": "  Study  TEAM  "}, state["owner"]), 201
    )
    role_object(created, state)
    assert created["name"] == "Study  TEAM" and created["hierarchy_position"] == 1
    assert created["is_default"] is False and created["id"] != state["default_role_id"]
    assert_pages(state, path, created)
    for forged in (None, {"X-Discordia-User-Id": OWNER, "X-Discordia-Is-Staff": "true"}):
        servers_result(
            request("POST", path, {"name": "Denied"}, state["member"], forged),
            403,
            {"detail": "Missing required permission"},
        )
    for method in ("GET", "POST"):
        payload = {"name": "Hidden"} if method == "POST" else None
        servers_result(
            request(method, path, payload, state["outsider"]),
            404,
            {"detail": "Server not found"},
        )
        status, body, _ = request(method, path, payload)
        assert status == 401 and body["code"] == "invalid_session", "Session boundary changed"
        servers_result(
            request(
                method,
                path,
                payload,
                extra_headers={"X-Discordia-User-Id": OWNER},
                origin="http://servers:8000",
            ),
            401,
            {"code": "invalid_gateway", "message": "Request must use the API Gateway."},
        )
    current = servers_result(request("GET", path, token=state["owner"]), 200)
    assert len(current["roles"]) == 2, "Denied create wrote a role"
    verify_selection(state, created)


def assert_pages(state, path, created):
    first = servers_result(request("GET", path + "?limit=1", token=state["member"]), 200)
    assert len(first["roles"]) == 1 and first["next_cursor"] == state["default_role_id"]
    query = urllib.parse.urlencode({"limit": 1, "cursor": first["next_cursor"]})
    last = servers_result(request("GET", path + "?" + query, token=state["member"]), 200)
    assert last == {
        "roles": [created],
        "access_version": first["access_version"],
        "next_cursor": None,
    }
    servers_result(
        request("GET", path + "?cursor=" + str(uuid4()), token=state["member"]),
        422,
        {"detail": "Invalid role list cursor"},
    )
    assert servers_result(request("GET", path + "?limit=101", token=state["member"]), 422)
    assert servers_result(request("POST", path, {"name": "\nInvalid"}, state["owner"]), 422)


def verify_selection(state, created):
    """Select and replay through Gateway, then refresh derived catalog markers."""
    path = f"/api/v1/servers/{state['server_id']}/default-role"
    payload = {"role_id": created["id"]}
    for forged in (None, {"X-Discordia-User-Id": OWNER, "X-Discordia-Is-Staff": "true"}):
        servers_result(
            request("PUT", path, payload, state["member"], forged),
            403,
            {"detail": "Missing required permission"},
        )
    servers_result(
        request("PUT", path, payload, state["outsider"]), 404, {"detail": "Server not found"}
    )
    status, body, _ = request("PUT", path, payload)
    assert status == 401 and body["code"] == "invalid_session", "Selection session bypass"
    servers_result(
        request(
            "PUT",
            path,
            payload,
            extra_headers={"X-Discordia-User-Id": OWNER},
            origin="http://servers:8000",
        ),
        401,
        {"code": "invalid_gateway", "message": "Request must use the API Gateway."},
    )
    selected = servers_result(request("PUT", path, payload, state["owner"]), 200)
    assert selected == created | {"is_default": True}, "Selection changed intrinsic role state"
    for _ in range(2):
        servers_result(request("PUT", path, payload, state["owner"]), 200, selected)
    catalog = servers_result(
        request("GET", path.replace("/default-role", "/roles"), token=state["member"]), 200
    )
    assert len(catalog["roles"]) == 2, "Selection changed the catalog"
    assert [role["id"] for role in catalog["roles"] if role["is_default"]] == [created["id"]]
    state["bootstrap_role_id"] = state["default_role_id"]
    state["default_role_id"] = created["id"]
    for role in catalog["roles"]:
        role_object(role, state)
    join_selected_default(state)
    STATE.write_text(json.dumps(state))
    STATE.chmod(0o600)


def join_selected_default(state):
    """Redeem a real invitation using the outsider's real session, without logging its bearer."""
    result = servers_result(
        request("POST", f"/api/v1/servers/{state['server_id']}/invitations", {}, state["owner"]),
        201,
    )
    bearer = urllib.parse.parse_qs(urllib.parse.urlsplit(result["invite_url"]).fragment)["token"][0]
    joined = servers_result(
        request("POST", "/api/v1/servers/invitations/redeem", {"token": bearer}, state["outsider"]),
        201,
    )
    assert joined["joined"] is True and joined["server_id"] == state["server_id"]
    state["joined_membership_id"] = joined["membership_id"]
    navigation = request("GET", f"/api/v1/servers/{state['server_id']}", token=state["outsider"])
    assert navigation[0] == 200, "Joined member cannot read Gateway navigation"
    assert navigation[1]["server"]["id"] == state["server_id"]
    summaries = request("GET", "/api/v1/servers", token=state["outsider"])
    assert summaries[0] == 200
    assert state["server_id"] in [item["id"] for item in summaries[1]["servers"]]


def verify_join_snapshot():
    """Read fixture SQL from a private pipe and assert the persisted assignment/event boundary."""
    state = json.loads(STATE.read_text())
    snapshot = json.load(sys.stdin)
    assert snapshot["default_role_id"] == state["default_role_id"], "Wrong persisted default"
    assert snapshot["access_version"] == 2, "Selection/replay advanced access state"
    assert snapshot["member_roles"] == [state["bootstrap_role_id"]], "Existing member reassigned"
    assert snapshot["outsider_roles"] == [state["default_role_id"]], "Join used another role"
    assert snapshot["outsider_memberships"] == [state["joined_membership_id"]], (
        "Join duplicated membership"
    )
    assert snapshot["invitation_uses"] == [1], "Join/replay consumed extra invitation uses"
    events = snapshot["events"]
    assert len(events) == 2, "Selection emitted an event or join omitted its membership intent"
    assert all(event["event_type"] == "servers.membership_changed.v1" for event in events)
    joined = [
        event
        for event in events
        if event["payload"]["membership_id"] == state["joined_membership_id"]
    ]
    assert len(joined) == 1 and joined[0]["payload"]["access_version"] == 2
    assert joined[0]["payload"]["present"] is True
    print("Default selection and real Gateway join persisted one selected-role assignment.")


def revoked():
    """Revoke the native session with real logout, then reuse its old access token."""
    state = json.loads(STATE.read_text())
    status, _, _ = request(
        "DELETE",
        "/api/v1/users/sessions/current",
        {"refresh_token": state["member_refresh"]},
        token=state["member"],
    )
    assert status == 204, "Native logout failed"
    path = f"/api/v1/servers/{state['server_id']}/roles"
    for method in ("GET", "POST"):
        status, body, _ = request(
            method, path, {"name": "Revoked"} if method == "POST" else None, state["member"]
        )
        assert status == 401 and body["code"] == "invalid_session", "Revoked session accepted"
    status, body, _ = request(
        "PUT",
        path.replace("/roles", "/default-role"),
        {"role_id": state["default_role_id"]},
        state["member"],
    )
    assert status == 401 and body["code"] == "invalid_session", "Revoked selection session accepted"
    status, body, _ = request(
        "DELETE", path + "/" + state["default_role_id"], {"version": 1}, state["member"]
    )
    assert status == 401 and body["code"] == "invalid_session", "Revoked deletion session accepted"


def unavailable():
    """A stopped disposable Users process retains Gateway's established failure boundary."""
    state = json.loads(STATE.read_text())
    status, body, _ = request(
        "GET", f"/api/v1/servers/{state['server_id']}/roles", token=state["owner"]
    )
    assert status == 503 and body["code"] == "session_validation_unavailable"
    status, body, _ = request(
        "PUT",
        f"/api/v1/servers/{state['server_id']}/default-role",
        {"role_id": state["default_role_id"]},
        state["owner"],
    )
    assert status == 503 and body["code"] == "session_validation_unavailable"
    status, body, _ = request(
        "DELETE",
        f"/api/v1/servers/{state['server_id']}/roles/{state['default_role_id']}",
        {"version": 1},
        state["owner"],
    )
    assert status == 503 and body["code"] == "session_validation_unavailable"


def prepare_deletion():
    """Create a target through Gateway before fixture-only assignment/grant seeding."""
    state = json.loads(STATE.read_text())
    target = servers_result(
        request(
            "POST",
            f"/api/v1/servers/{state['server_id']}/roles",
            {"name": "Delete assigned"},
            state["owner"],
        ),
        201,
    )
    role_object(target, state)
    state["deletion_role_id"] = target["id"]
    STATE.write_text(json.dumps(state))
    STATE.chmod(0o600)


def deletion_denials():
    """Reject stale/default/forged/nonmember requests before comparing private SQL counts."""
    state = json.loads(STATE.read_text())
    path = f"/api/v1/servers/{state['server_id']}/roles/"
    target = path + state["deletion_role_id"]
    for forged in (None, {"X-Discordia-User-Id": OWNER, "X-Discordia-Is-Staff": "true"}):
        servers_result(
            request("DELETE", target, {"version": 1}, state["member"], forged),
            403,
            {"detail": "Missing required permission"},
        )
    servers_result(
        request("DELETE", target, {"version": 1}, state["stranger"]),
        404,
        {"detail": "Server not found"},
    )
    servers_result(
        request("DELETE", target, {"version": 2}, state["owner"]),
        409,
        {"detail": "Role version conflict"},
    )
    for version in (1, 2):
        servers_result(
            request(
                "DELETE", path + state["default_role_id"], {"version": version}, state["owner"]
            ),
            409,
            {"detail": "Default role cannot be deleted"},
        )
    for version in (None, True, "1", 0, 2**63):
        servers_result(request("DELETE", target, {"version": version}, state["owner"]), 422)
    status, body, _ = request("DELETE", target, {"version": 1})
    assert status == 401 and body["code"] == "invalid_session", "Deletion session bypass"
    servers_result(
        request(
            "DELETE",
            target,
            {"version": 1},
            extra_headers={"X-Discordia-User-Id": OWNER},
            origin="http://servers:8000",
        ),
        401,
        {"code": "invalid_gateway", "message": "Request must use the API Gateway."},
    )
    member = "00000000-0000-4000-8000-000000000175"
    assert current_access(state, member, "manage_messages")[0] == 200


def current_access(state, actor, permission):
    """Use private runtime service authentication; never print headers or credentials."""
    header = os.environ.get("INTERNAL_SERVICE_AUTH_HEADER", "X-Service-Authorization")
    return request(
        "POST",
        "/internal/v1/channel-access-decisions",
        {
            "user_id": actor,
            "server_id": state["server_id"],
            "channel_id": state["deletion_before"]["text_channel_id"],
            "permission": permission,
        },
        extra_headers={header: os.environ["INTERNAL_SERVICE_CREDENTIAL"]},
        origin="http://servers:8000",
    )


def deletion_success():
    """Delete an assigned target, repeat safely, and observe fresh unique/overlapping access."""
    state = json.loads(STATE.read_text())
    path = f"/api/v1/servers/{state['server_id']}/roles/{state['deletion_role_id']}"
    body = servers_result(request("DELETE", path, {"version": 1}, state["owner"]), 204)
    assert body is None, "Deletion returned a body"
    servers_result(
        request("DELETE", path, {"version": 1}, state["owner"]),
        404,
        {"detail": "Role not found"},
    )
    member = "00000000-0000-4000-8000-000000000175"
    denied = current_access(state, member, "manage_messages")
    assert denied[0] == 404 and denied[1] == {"allowed": False}, "Deleted grant survived"
    view = current_access(state, member, "view_channels")
    assert view[0] == 200 and view[1]["access_version"] == 3, "Overlapping grant disappeared"
    assert current_access(state, OWNER, "manage_messages")[0] == 200, "Owner bypass disappeared"


def bootstrap_deletion():
    """The earlier real selection permits deleting the originally bootstrapped default."""
    state = json.loads(STATE.read_text())
    path = f"/api/v1/servers/{state['server_id']}/roles/{state['bootstrap_role_id']}"
    assert servers_result(request("DELETE", path, {"version": 1}, state["owner"]), 204) is None
    servers_result(
        request("DELETE", path, {"version": 1}, state["owner"]),
        404,
        {"detail": "Role not found"},
    )
    servers_result(
        request("DELETE", path, {"version": 1}, state["member"]),
        403,
        {"detail": "Missing required permission"},
    )
    catalog = servers_result(request("GET", path.rsplit("/", 1)[0], token=state["owner"]), 200)
    assert [role["id"] for role in catalog["roles"]] == [state["default_role_id"]]
    assert catalog["roles"][0]["is_default"] is True
    outsider = "00000000-0000-4000-8000-000000000176"
    assert current_access(state, outsider, "view_channels")[0] == 200, "Selected join lost access"


def deletion_snapshot(mode):
    """Assert private SQL observations without exposing sessions or credential-bearing state."""
    state = json.loads(STATE.read_text())
    snapshot = json.load(sys.stdin)
    if mode == "before":
        assert snapshot["access_version"] == 2 and len(snapshot["roles"]) == 3
        target = state["deletion_role_id"]
        assert len([row for row in snapshot["assignments"] if row["role_id"] == target]) == 2
        assert len([row for row in snapshot["permissions"] if row["role_id"] == target]) == 6
        state["deletion_before"] = snapshot
    elif mode in {"denied", "unchanged"}:
        previous = state["deletion_before"] if mode == "denied" else state["post_deletion_snapshot"]
        assert snapshot == previous, "Rejected deletion changed owned state"
    else:
        before = state["deletion_before"] if mode == "after" else state["post_deletion_snapshot"]
        target = state["deletion_role_id"] if mode == "after" else state["bootstrap_role_id"]
        event = assert_deletion_cleanup(before, snapshot, target)
        assert_permission_intent(event, state, snapshot["access_version"])
        state["post_deletion_snapshot"] = snapshot
    STATE.write_text(json.dumps(state))
    STATE.chmod(0o600)


def assert_deletion_cleanup(before, after, target):
    """Compare all scoped child state and require exactly one conservative increment/intent."""
    assert after["access_version"] == before["access_version"] + 1
    for key in ("roles", "permissions", "assignments"):
        id_key = "id" if key == "roles" else "role_id"
        assert after[key] == [row for row in before[key] if row[id_key] != target]
    for key in ("default_role_id", "memberships", "text_channel_id", "invitation_uses"):
        assert after[key] == before[key], "Deletion changed unrelated state"
    prior = {row["id"]: row for row in before["events"]}
    assert {row["id"]: row for row in after["events"] if row["id"] in prior} == prior
    events = [row for row in after["events"] if row["id"] not in prior]
    assert len(events) == 1, "Deletion did not emit exactly one intent"
    return events[0]


def assert_permission_intent(event, state, version):
    """Check the persisted server-wide wire contract without claiming broker delivery."""
    assert event["event_type"] == "servers.permissions_changed.v1"
    assert event["access_version"] == version
    payload = event["payload"]
    assert set(payload) == {"server_id", "access_version", "actor_id", "changed_at"}
    assert payload["server_id"] == event["server_id"] == state["server_id"]
    assert payload["actor_id"] == OWNER
    assert type(payload["access_version"]) is int and payload["access_version"] == version
    assert payload["changed_at"].endswith("Z")
    assert datetime.fromisoformat(payload["changed_at"]).utcoffset().total_seconds() == 0
    assert event["published_at"] is None, "Pending intent incorrectly marked published"


if __name__ == "__main__":
    action = sys.argv[1]
    if action == "contexts":
        contexts(sys.argv[2:])
    elif action == "fixture-configuration":
        fixture_configuration(sys.argv[2:])
    elif action == "bootstrap":
        bootstrap()
    elif action == "verify":
        verify()
    elif action == "join-snapshot":
        verify_join_snapshot()
    elif action == "revoked":
        revoked()
    elif action == "unavailable":
        unavailable()
    elif action == "prepare-deletion":
        prepare_deletion()
    elif action == "deletion-denials":
        deletion_denials()
    elif action == "deletion-success":
        deletion_success()
    elif action == "bootstrap-deletion":
        bootstrap_deletion()
    elif action == "deletion-snapshot":
        deletion_snapshot(sys.argv[2])
    else:
        raise ValueError("Unknown role catalog test action")
