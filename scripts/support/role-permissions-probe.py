"""Exercise role replacement against isolated real Users, Gateway and Servers.

Native session secrets stay in the existing private fixture file. Direct database
access belongs only to disposable test fixture seeding and state evidence; public
commands and current internal decisions always cross their maintained HTTP boundary.
"""

import asyncio
import importlib.util
import json
import os
import sys
from pathlib import Path
from uuid import UUID, uuid4

spec = importlib.util.spec_from_file_location(
    "role_catalog_probe", Path(__file__).with_name("role-catalog-probe.py")
)
catalog = importlib.util.module_from_spec(spec)
spec.loader.exec_module(catalog)
STATE = catalog.STATE
OWNER = catalog.OWNER
ACTORS = {
    "member": "00000000-0000-4000-8000-000000000175",
    "peer": "00000000-0000-4000-8000-000000000177",
    "manager": "00000000-0000-4000-8000-000000000178",
    "administrator": "00000000-0000-4000-8000-000000000179",
}
request = catalog.request
servers_result = catalog.servers_result


def save(state):
    STATE.write_text(json.dumps(state))
    STATE.chmod(0o600)


def contexts(arguments):
    """Reuse isolation checks, then configure only a disposable internal credential."""
    catalog.contexts(arguments)
    filename, _, project = arguments
    config = json.loads(Path(filename).read_text())
    environment = config["services"]["servers"]["environment"]
    environment["INTERNAL_SERVICE_AUTH_HEADER"] = "X-Service-Authorization"
    environment["INTERNAL_SERVICE_CREDENTIAL"] = str(uuid4())
    Path(filename).write_text(json.dumps(config))
    print(f"Owned Compose project: {project}; databases: tmpfs; published ports: dynamic loopback")


def path(state, role=None):
    return f"/api/v1/servers/{state['server_id']}/roles/{role or state['target']['id']}/permissions"


def edit(state, grants, *, actor="owner", role=None, version=1, extra=None):
    return request(
        "PUT", path(state, role), {"permissions": grants, "version": version}, state[actor], extra
    )


def bootstrap():
    """Create identities and roles through real login/create/edit before seeding assignments."""
    catalog.bootstrap()
    state = json.loads(STATE.read_text())
    for actor in ["peer", "manager", "administrator"]:
        state[actor] = catalog.login(f"role-{actor}@example.test")["access_token"]
    base = f"/api/v1/servers/{state['server_id']}/roles"
    for name in ["target", "manager_role", "admin_role", "second_admin"]:
        state[name] = servers_result(request("POST", base, {"name": name}, state["owner"]), 201)
    for name, grants in [
        ("manager_role", catalog.BASELINE + ["manage_roles"]),
        ("admin_role", ["administrator"]),
        ("second_admin", ["administrator"]),
    ]:
        state[name] = servers_result(edit(state, grants, role=state[name]["id"]), 200)
    save(state)


async def database():
    import asyncpg

    return await asyncpg.connect(
        host=os.environ["DATABASE_HOST"],
        port=int(os.environ.get("DATABASE_PORT", "5432")),
        database=os.environ["DATABASE_NAME"],
        user=os.environ["DATABASE_USER"],
        password=os.environ["DATABASE_PASSWORD"],
        timeout=10,
    )


async def fixtures():
    """Assign current memberships only in this owned ephemeral database."""
    state = json.loads(STATE.read_text())
    connection = await database()
    try:
        async with connection.transaction():
            for actor, user_id in ACTORS.items():
                membership = uuid4()
                await connection.execute(
                    "INSERT INTO memberships (id, server_id, user_id) VALUES ($1, $2, $3)",
                    membership,
                    UUID(state["server_id"]),
                    UUID(user_id),
                )
                assigned = {
                    "member": ["target"],
                    "peer": ["target"],
                    "manager": ["manager_role"],
                    "administrator": ["admin_role", "second_admin"],
                }[actor]
                for role in assigned:
                    await connection.execute(
                        "INSERT INTO membership_roles (server_id, membership_id, role_id) "
                        "VALUES ($1, $2, $3)",
                        UUID(state["server_id"]),
                        membership,
                        UUID(state[role]["id"]),
                    )
            channels = await connection.fetch(
                "SELECT id, kind FROM channels WHERE server_id = $1", UUID(state["server_id"])
            )
            for kind in ["text", "voice"]:
                state[f"{kind}_channel"] = str(
                    next(row["id"] for row in channels if row["kind"] == kind)
                )
    finally:
        await connection.close()
    save(state)


async def snapshot(state):
    """One statement captures exact grants, assignments, audit fields and pending intent."""
    connection = await database()
    try:
        raw = await connection.fetchval(
            """
            SELECT jsonb_build_object(
                'server', to_jsonb(s),
                'roles', (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id)
                          FROM roles r WHERE r.server_id = s.id),
                'permissions', (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.role_id, p.permission)
                                FROM role_permissions p JOIN roles r ON r.id = p.role_id
                                WHERE r.server_id = s.id),
                'memberships', (SELECT jsonb_agg(to_jsonb(m) ORDER BY m.id)
                                FROM memberships m WHERE m.server_id = s.id),
                'assignments', (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.membership_id, a.role_id)
                               FROM membership_roles a WHERE a.server_id = s.id),
                'outbox', (SELECT jsonb_agg(to_jsonb(o) ORDER BY o.id)
                          FROM community_outbox o WHERE o.server_id = s.id)
            ) FROM servers s WHERE s.id = $1
            """,
            UUID(state["server_id"]),
        )
        return json.loads(raw)
    finally:
        await connection.close()


def state_snapshot(state):
    return asyncio.run(snapshot(state))


def denied(state, operation, status, detail=None, code=None):
    before = state_snapshot(state)
    response = operation()
    if code:
        assert response[0] == status and response[1]["code"] == code, (
            "Ingress/session denial changed"
        )
    else:
        servers_result(response, status, {"detail": detail} if detail else None)
    assert state_snapshot(state) == before, "Rejected command mutated state"


def real_change(state, operation, target, grants, actor_id):
    before = state_snapshot(state)
    response = servers_result(operation(), 200)
    assert set(response) == catalog.FIELDS, "Common role shape changed"
    after = state_snapshot(state)
    assert response["permissions"] == sorted(set(grants))
    old_roles = {row["id"]: row for row in before["roles"]}
    new_roles = {row["id"]: row for row in after["roles"]}
    assert set(old_roles) == set(new_roles)
    for identifier, row in new_roles.items():
        previous = old_roles[identifier]
        if identifier == target:
            assert row["version"] == previous["version"] + 1
            assert row["updated_at"] != previous["updated_at"]
            assert {k: v for k, v in row.items() if k not in {"version", "updated_at"}} == {
                k: v for k, v in previous.items() if k not in {"version", "updated_at"}
            }
        else:
            assert row == previous
    assert after["server"] == before["server"] | {
        "access_version": before["server"]["access_version"] + 1
    }
    assert after["assignments"] == before["assignments"]
    assert after["memberships"] == before["memberships"]
    old_grants = before["permissions"] or []
    new_grants = after["permissions"] or []
    assert [p for p in new_grants if p["role_id"] != target] == [
        p for p in old_grants if p["role_id"] != target
    ]
    assert sorted(p["permission"] for p in new_grants if p["role_id"] == target) == sorted(
        set(grants)
    )
    old_events = {row["id"]: row for row in before["outbox"]}
    added = [row for row in after["outbox"] if row["id"] not in old_events]
    assert all(row in after["outbox"] for row in old_events.values())
    assert len(added) == 1, "Real edit must emit one server invalidation"
    event = added[0]
    version = after["server"]["access_version"]
    assert event["server_id"] == state["server_id"] and event["access_version"] == version
    assert event["event_type"] == "servers.permissions_changed.v1"
    assert event["published_at"] is None
    payload = event["payload"]
    assert set(payload) == {"server_id", "access_version", "actor_id", "changed_at"}
    assert payload["server_id"] == state["server_id"] and payload["access_version"] == version
    assert payload["actor_id"] == actor_id
    assert response["version"] == new_roles[target]["version"]
    return response, version


def decision(state, actor, permission):
    voice = permission in {"connect_voice", "speak"}
    return request(
        "POST",
        "/internal/v1/channel-access-decisions",
        {
            "user_id": ACTORS[actor],
            "server_id": state["server_id"],
            "channel_id": state["voice_channel" if voice else "text_channel"],
            "permission": permission,
        },
        extra_headers={
            os.environ["INTERNAL_SERVICE_AUTH_HEADER"]: os.environ["INTERNAL_SERVICE_CREDENTIAL"]
        },
        origin="http://servers:8000",
    )


def verify():
    state = json.loads(STATE.read_text())
    for health in ["/readyz", "/livez"]:
        assert request("GET", health, origin="http://servers:8000")[0] == 200
    document = request("GET", "/openapi.json", origin="http://servers:8000")[1]
    assert "put" in document["paths"]["/api/v1/servers/{server_id}/roles/{role_id}/permissions"]
    before = state_snapshot(state)
    for actor, status, detail in [
        ("outsider", 404, "Server not found"),
        ("member", 403, "Missing required permission"),
    ]:
        denied(state, lambda actor=actor: edit(state, [], actor=actor), status, detail)
    denied(
        state,
        lambda: edit(
            state,
            [],
            actor="member",
            extra={
                "X-Discordia-User-Id": OWNER,
                "X-Discordia-Is-Staff": "true",
                "X-Discordia-Gateway-Authorization": "forged",
            },
        ),
        403,
        "Missing required permission",
    )
    denied(
        state,
        lambda: edit(state, [], actor="manager", role=state["admin_role"]["id"], version=2),
        403,
        "Missing required permission",
    )
    denied(
        state,
        lambda: edit(state, ["administrator"], actor="manager"),
        403,
        "Missing required permission",
    )
    assert state_snapshot(state) == before
    for actor in ["member", "peer"]:
        for permission in ["view_channels", "send_messages", "connect_voice", "speak"]:
            assert decision(state, actor, permission)[0] == 200, "Assignee baseline missing"
    target = state["target"]["id"]
    changed, version = real_change(
        state,
        lambda: edit(state, ["view_channels"], actor="manager"),
        target,
        ["view_channels"],
        ACTORS["manager"],
    )
    for actor in ["member", "peer"]:
        allowed = decision(state, actor, "view_channels")
        assert allowed[0] == 200 and allowed[1]["access_version"] == version
        for permission in ["send_messages", "connect_voice", "speak"]:
            denied_decision = decision(state, actor, permission)
            assert denied_decision[:2] == (404, {"allowed": False})
        print(f"Fresh assignee decision: {actor}; access_version: {version}; sending denied")
    before = state_snapshot(state)
    noop = servers_result(edit(state, ["view_channels", "view_channels"], version=2), 200)
    assert noop == changed and state_snapshot(state) == before
    for grants in [[], ["view_channels"]]:
        denied(state, lambda grants=grants: edit(state, grants), 409, "Role version conflict")
    denied(state, lambda: edit(state, [], role=str(uuid4())), 404, "Role not found")
    denied(
        state,
        lambda: request("PUT", path(state), {"permissions": [], "version": True}, state["owner"]),
        422,
    )
    denied(
        state,
        lambda: edit(state, [], actor="administrator", role=state["admin_role"]["id"], version=2),
        409,
        "Cannot remove your own administrator permission",
    )
    real_change(
        state,
        lambda: edit(state, [], version=2, actor="administrator"),
        target,
        [],
        ACTORS["administrator"],
    )
    for actor in ["member", "peer"]:
        assert decision(state, actor, "view_channels")[:2] == (404, {"allowed": False})
    default = state["default_role_id"]
    response, _ = real_change(
        state,
        lambda: edit(state, ["view_channels"], role=default),
        default,
        ["view_channels"],
        OWNER,
    )
    assert response["is_default"] is True
    page = servers_result(
        request("GET", f"/api/v1/servers/{state['server_id']}/roles", token=state["owner"]), 200
    )
    assert next(row for row in page["roles"] if row["id"] == target)["permissions"] == []
    denied(
        state,
        lambda: request("PUT", path(state), {"permissions": [], "version": 3}),
        401,
        code="invalid_session",
    )
    denied(
        state,
        lambda: request(
            "PUT",
            path(state),
            {"permissions": [], "version": 3},
            extra_headers={"X-Discordia-User-Id": OWNER},
            origin="http://servers:8000",
        ),
        401,
        code="invalid_gateway",
    )
    print(
        "Role replacement: authority, versions, no-op, default, "
        "two assignees and exact pending intent"
    )


async def owner_guard_fixture():
    state = json.loads(STATE.read_text())
    connection = await database()
    try:
        await connection.execute(
            "INSERT INTO membership_roles (server_id, membership_id, role_id) "
            "SELECT id, owner_membership_id, $2 FROM servers WHERE id = $1",
            UUID(state["server_id"]),
            UUID(state["admin_role"]["id"]),
        )
    finally:
        await connection.close()


def owner_guard():
    state = json.loads(STATE.read_text())
    denied(
        state,
        lambda: edit(state, [], role=state["admin_role"]["id"], version=2),
        409,
        "Cannot remove your own administrator permission",
    )


def revoked():
    state = json.loads(STATE.read_text())
    status, _, _ = request(
        "DELETE",
        "/api/v1/users/sessions/current",
        {"refresh_token": state["member_refresh"]},
        state["member"],
    )
    assert status == 204, "Native logout failed"
    denied(state, lambda: edit(state, [], actor="member", version=3), 401, code="invalid_session")
    print("Revoked native session rejected without mutation")


def unavailable():
    state = json.loads(STATE.read_text())
    denied(state, lambda: edit(state, [], version=3), 503, code="session_validation_unavailable")
    print("Unavailable session validation rejected without mutation")


if __name__ == "__main__":
    action = sys.argv[1]
    if action == "contexts":
        contexts(sys.argv[2:])
    elif action == "fixtures":
        asyncio.run(fixtures())
    elif action == "owner-guard-fixture":
        asyncio.run(owner_guard_fixture())
    elif action == "bootstrap":
        bootstrap()
    elif action == "verify":
        verify()
    elif action == "owner-guard":
        owner_guard()
    elif action == "revoked":
        revoked()
    elif action == "unavailable":
        unavailable()
    else:
        raise ValueError("Unknown role permissions probe action")
