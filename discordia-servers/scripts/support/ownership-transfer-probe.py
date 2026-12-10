"""Exercise ownership transfer with real sessions through the isolated Gateway.

Session credentials stay in a private disposable state file. Direct PostgreSQL
access is limited to fixture membership creation and exact committed-state evidence;
all ownership commands and reads cross the maintained public HTTP boundary.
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

STATE = Path("/test-state/ownership-transfer-session.json")
OWNER = UUID("00000000-0000-4000-8000-000000000210")
TARGET = UUID("00000000-0000-4000-8000-000000000211")
THIRD = UUID("00000000-0000-4000-8000-000000000212")
request = catalog.request


def contexts(arguments):
    """Reuse the maintained isolation checks for the disposable three-service stack."""
    catalog.contexts(arguments)


def result(operation, status, expected=None):
    actual, body, headers = operation
    assert actual == status, "Unexpected ownership-transfer status"
    if status not in {401, 503}:
        assert headers.get("Cache-Control") == "no-store", "Servers result was cacheable"
    if expected is not None:
        assert body == expected, "Unexpected ownership-transfer response"
    return body


def login(email):
    status, body, _ = request(
        "POST",
        "/api/v1/users/sessions",
        {
            "email": email,
            "password": "ownership-test-only-password",
            "refresh_token_delivery": "body",
        },
    )
    assert status == 201, "Fixture login failed"
    assert body.get("access_token") and body.get("refresh_token"), "Native session missing"
    return body


def save(state):
    with open(STATE, "w", opener=lambda path, flags: os.open(path, flags, 0o600)) as output:
        json.dump(state, output)
    STATE.chmod(0o600)


def bootstrap():
    """Create the community through real login and server-creation contracts."""
    sessions = {
        "owner": login("transfer-owner@example.test"),
        "target": login("transfer-target@example.test"),
        "third": login("transfer-third@example.test"),
    }
    status, body, _ = request(
        "POST",
        "/api/v1/servers",
        {"name": "Ownership transfer fixture", "request_id": str(uuid4())},
        sessions["owner"]["access_token"],
    )
    assert status == 201, "Fixture server creation failed"
    save(
        {
            "server_id": body["server"]["id"],
            "default_role_id": body["server"]["default_role_id"],
            "owner_membership_id": body["server"]["owner_membership_id"],
            **{name: values["access_token"] for name, values in sessions.items()},
            "target_refresh": sessions["target"]["refresh_token"],
        }
    )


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
    """Create only recipient and third-party memberships in the owned test database."""
    state = json.loads(STATE.read_text())
    connection = await database()
    try:
        async with connection.transaction():
            memberships = {}
            for name, user_id in (("target", TARGET), ("third", THIRD)):
                membership_id = uuid4()
                memberships[name] = str(membership_id)
                await connection.execute(
                    "INSERT INTO memberships (id, server_id, user_id) VALUES ($1, $2, $3)",
                    membership_id,
                    UUID(state["server_id"]),
                    user_id,
                )
                await connection.execute(
                    "INSERT INTO membership_roles (server_id, membership_id, role_id) "
                    "VALUES ($1, $2, $3)",
                    UUID(state["server_id"]),
                    membership_id,
                    UUID(state["default_role_id"]),
                )
    finally:
        await connection.close()
    state["memberships"] = memberships
    save(state)


async def snapshot(state):
    """Capture owner, version, audit, role assignments and permission invalidations."""
    connection = await database()
    try:
        server = await connection.fetchrow(
            "SELECT owner_membership_id, access_version FROM servers WHERE id=$1",
            UUID(state["server_id"]),
        )
        transfers = await connection.fetch(
            "SELECT id, from_user_id, to_user_id, target_membership_id, status, "
            "created_at, resolved_at FROM ownership_transfers WHERE server_id=$1 "
            "ORDER BY created_at, id",
            UUID(state["server_id"]),
        )
        assignments = await connection.fetch(
            "SELECT membership_id, role_id FROM membership_roles WHERE server_id=$1 "
            "ORDER BY membership_id, role_id",
            UUID(state["server_id"]),
        )
        events = await connection.fetch(
            "SELECT id, access_version, payload FROM community_outbox "
            "WHERE server_id=$1 AND event_type='servers.permissions_changed.v1' ORDER BY id",
            UUID(state["server_id"]),
        )
        return {
            "owner_membership_id": str(server["owner_membership_id"]),
            "access_version": server["access_version"],
            "transfers": [dict(row) for row in transfers],
            "assignments": [dict(row) for row in assignments],
            "events": [
                dict(row)
                | {
                    "payload": (
                        json.loads(row["payload"])
                        if isinstance(row["payload"], str)
                        else row["payload"]
                    )
                }
                for row in events
            ],
        }
    finally:
        await connection.close()


def state_snapshot(state):
    return asyncio.run(snapshot(state))


def path(state, suffix=""):
    return f"/api/v1/servers/{state['server_id']}/ownership-transfers{suffix}"


def verify():
    """Prove proposal, visibility, rejection, acceptance and durable side effects."""
    state = json.loads(STATE.read_text())
    for health in ("/livez", "/readyz"):
        assert request("GET", health, origin="http://servers:8000")[0] == 200, "Servers unhealthy"
    before = state_snapshot(state)
    proposal = {"target_membership_id": state["memberships"]["target"]}
    first = result(request("POST", path(state), proposal, state["owner"]), 201)
    assert result(request("POST", path(state), proposal, state["owner"]), 200) == first
    assert first["status"] == "pending" and first["resolved_at"] is None
    assert first["from_user_id"] == str(OWNER) and first["to_user_id"] == str(TARGET)
    assert first["target_membership_id"] == state["memberships"]["target"]
    for participant in ("owner", "target"):
        assert (
            result(request("GET", path(state, "/pending"), token=state[participant]), 200) == first
        )
    hidden = {"detail": "Ownership transfer not found"}
    result(request("GET", path(state, "/pending"), token=state["third"]), 404, hidden)
    result(
        request(
            "GET",
            path(state, "/pending"),
            token=state["third"],
            extra_headers={"X-Discordia-User-Id": str(OWNER)},
        ),
        404,
        hidden,
    )
    rejected = result(
        request(
            "PUT",
            path(state, f"/{first['id']}"),
            {"decision": "rejected"},
            state["target"],
        ),
        200,
    )
    assert rejected["status"] == "rejected" and rejected["resolved_at"]
    assert (
        result(
            request(
                "PUT",
                path(state, f"/{first['id']}"),
                {"decision": "rejected"},
                state["target"],
            ),
            200,
        )
        == rejected
    )
    result(
        request(
            "PUT",
            path(state, f"/{first['id']}"),
            {"decision": "accepted"},
            state["target"],
        ),
        409,
        {"detail": "Ownership transfer already resolved"},
    )
    after_rejection = state_snapshot(state)
    assert after_rejection["owner_membership_id"] == before["owner_membership_id"]
    assert after_rejection["access_version"] == before["access_version"]
    assert after_rejection["assignments"] == before["assignments"]
    assert not after_rejection["events"]

    second = result(request("POST", path(state), proposal, state["owner"]), 201)
    result(
        request(
            "PUT",
            path(state, f"/{second['id']}"),
            {"decision": "accepted"},
            state["third"],
        ),
        404,
        hidden,
    )
    accepted = result(
        request(
            "PUT",
            path(state, f"/{second['id']}"),
            {"decision": "accepted"},
            state["target"],
        ),
        200,
    )
    assert accepted["status"] == "accepted" and accepted["resolved_at"]
    assert (
        result(
            request(
                "PUT",
                path(state, f"/{second['id']}"),
                {"decision": "accepted"},
                state["target"],
            ),
            200,
        )
        == accepted
    )
    navigation = result(
        request("GET", f"/api/v1/servers/{state['server_id']}", token=state["target"]), 200
    )
    assert navigation["server"]["owner_membership_id"] == state["memberships"]["target"]
    listing = result(request("GET", "/api/v1/servers", token=state["target"]), 200)
    listed = next(server for server in listing["servers"] if server["id"] == state["server_id"])
    assert listed["owner_membership_id"] == state["memberships"]["target"]
    result(
        request(
            "POST",
            path(state),
            {"target_membership_id": state["memberships"]["third"]},
            state["owner"],
        ),
        403,
        {"detail": "Current owner required"},
    )

    after = state_snapshot(state)
    assert after["owner_membership_id"] == state["memberships"]["target"]
    assert after["access_version"] == before["access_version"] + 1
    assert [row["status"] for row in after["transfers"]] == ["rejected", "accepted"]
    assert all(row["resolved_at"] is not None for row in after["transfers"])
    assert len(after["events"]) == 1
    event = after["events"][0]
    assert event["access_version"] == after["access_version"]
    assert set(event["payload"]) == {"server_id", "access_version", "actor_id", "changed_at"}
    assert event["payload"]["server_id"] == state["server_id"]
    assert event["payload"]["actor_id"] == str(TARGET)
    state["accepted_transfer_id"] = second["id"]
    save(state)


def denied_without_mutation(state, operation, status, code):
    before = state_snapshot(state)
    actual, body, _ = operation()
    assert actual == status and body["code"] == code, "Session boundary changed"
    assert state_snapshot(state) == before, "Rejected session mutated transfer state"


def revoked():
    state = json.loads(STATE.read_text())
    status, _, _ = request(
        "DELETE",
        "/api/v1/users/sessions/current",
        {"refresh_token": state["target_refresh"]},
        state["target"],
    )
    assert status == 204, "Native logout failed"
    denied_without_mutation(
        state,
        lambda: request(
            "POST",
            path(state),
            {"target_membership_id": state["memberships"]["third"]},
            state["target"],
        ),
        401,
        "invalid_session",
    )


def unavailable():
    state = json.loads(STATE.read_text())
    denied_without_mutation(
        state,
        lambda: request("GET", f"/api/v1/servers/{state['server_id']}", token=state["owner"]),
        503,
        "session_validation_unavailable",
    )


if __name__ == "__main__":
    action = sys.argv[1]
    if action == "contexts":
        contexts(sys.argv[2:])
    elif action == "bootstrap":
        bootstrap()
    elif action == "fixtures":
        asyncio.run(fixtures())
    elif action == "verify":
        verify()
    elif action == "revoked":
        revoked()
    elif action == "unavailable":
        unavailable()
    else:
        raise ValueError("Unknown ownership-transfer probe action")
