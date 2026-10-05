"""Prepare an isolated Users/Gateway stack and verify staff account discovery.

Runtime credentials stay in memory or private temporary files. Compose input is
read-only; unrelated services, fixed ports and shared image tags are removed.
"""

import json
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from uuid import uuid4

GATEWAY = "http://gateway:8000"
PATH = "/api/v1/users/admin"
STATE = Path("/test-state/session.json")
STAFF = "00000000-0000-4000-8000-000000000243"
MEMBER = "00000000-0000-4000-8000-000000000244"
SUSPENDED = "00000000-0000-4000-8000-000000000245"


def prepare(arguments):
    """Remove unrelated owners and prohibit attachment to existing external resources."""
    source, target, repository, state, project = arguments
    config = json.loads(Path(source).read_text())
    for network in config.get("networks", {}).values():
        if network.get("external"):
            raise ValueError("External test networks are unsupported")
        network.pop("name", None)
    if any(volume.get("external") for volume in config.get("volumes", {}).values()):
        raise ValueError("External test volumes are unsupported")
    names = {
        "users-db-test",
        "users-db-bootstrap-test",
        "users-migrations",
        "users",
        "gateway",
        "identity-echo",
    }
    services = {name: value for name, value in config["services"].items() if name in names}
    for name, service in services.items():
        for port in service.get("ports", []):
            port.update(published="0", host_ip="127.0.0.1")
        if "build" in service:
            owner = "gateway" if name == "gateway" else "users"
            service["image"] = f"{project}-{owner}:test"
            if owner == "users":
                service["build"]["context"] = repository
    _wire_services(services, repository, state, project)
    config["services"] = services
    config.pop("name", None)
    config.pop("volumes", None)
    Path(target).write_text(json.dumps(config))


def _wire_services(services, repository, state, project):
    """Protect real ingress with a disposable credential and disable unrelated workers."""
    services["identity-echo"]["image"] = f"{project}-users:test"
    services["identity-echo"]["networks"]["default"]["aliases"] = [
        "servers",
        "communications",
        "communications-replica",
        "notifications",
    ]
    environment = services["users"]["environment"]
    for key in list(environment):
        if key.startswith(("RABBITMQ_", "CDN_", "CLOUDINARY_")):
            del environment[key]
    for key in (
        "SESSION_REVOCATION_PUBLISHER_ENABLED",
        "RECOVERY_PUBLISHER_ENABLED",
        "RECOVERY_ENABLED",
    ):
        environment[key] = "false"
    credential = str(uuid4())
    environment["GATEWAY_SERVICE_CREDENTIAL"] = credential
    services["gateway"]["environment"]["DISCORDIA_BACKEND_SERVICE_CREDENTIAL"] = credential
    services["users"]["volumes"].extend(
        [
            {
                "type": "bind",
                "source": str(Path(repository) / "tests/integration"),
                "target": "/test-support",
                "read_only": True,
            },
            {"type": "bind", "source": state, "target": "/test-state"},
        ]
    )


def request(method, path, payload=None, token=None, extra_headers=None, origin=GATEWAY):
    """Return HTTP results without printing credentials or raw response bodies."""
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    headers.update(extra_headers or {})
    body = json.dumps(payload).encode() if payload is not None else None
    operation = urllib.request.Request(origin + path, method=method, data=body, headers=headers)
    try:
        response = urllib.request.urlopen(operation, timeout=10)
    except urllib.error.HTTPError as error:
        response = error
    with response:
        data = response.read()
        return response.status, json.loads(data) if data else None, response.headers


def login(email):
    """Create a real native-delivery session through Gateway's public bootstrap route."""
    status, session, _ = request(
        "POST",
        "/api/v1/users/sessions",
        {
            "email": email,
            "password": "administrative-test-only-password",
            "refresh_token_delivery": "body",
        },
    )
    assert status == 201, "Fixture login failed"
    return session


def verify():
    """Prove paging, filters, minimum data and rejection of forged public identity."""
    staff = login("alpha-staff@example.test")
    member = login("beta-member@example.test")
    assert request("GET", PATH)[0] == 401, "Missing session accepted"
    assert request("GET", PATH, token=member["access_token"])[0] == 403, "Non-staff accepted"
    forged = {"X-Discordia-Is-Staff": "true", "X-Discordia-User-Id": STAFF}
    assert request("GET", PATH, token=member["access_token"], extra_headers=forged)[0] == 403
    assert request("GET", PATH, extra_headers=forged, origin="http://users:8000")[0] == 401
    _assert_pages(staff["access_token"])
    _assert_filters(staff["access_token"])
    assert request("GET", PATH + "?cursor=" + str(uuid4()), token=staff["access_token"])[0] == 422
    STATE.write_text(json.dumps(staff))
    STATE.chmod(0o600)


def _assert_pages(token):
    """Traverse tied creation-time pages without duplicate accounts or secret fields."""
    status, first, headers = request("GET", PATH + "?limit=2", token=token)
    assert status == 200 and headers["Cache-Control"] == "no-store"
    assert len(first["users"]) == 2 and first["next_cursor"] == first["users"][-1]["id"]
    status, last, _ = request("GET", PATH + "?limit=2&cursor=" + first["next_cursor"], token=token)
    assert status == 200 and len(last["users"]) == 1 and last["next_cursor"] is None
    users = first["users"] + last["users"]
    assert [user["id"] for user in users] == [SUSPENDED, MEMBER, STAFF]
    assert all(set(user) == {"id", "email", "name", "status", "created_at"} for user in users)


def _assert_filters(token):
    """Combine state with case-insensitive literal email/name prefix matching."""
    for query, expected in [
        ({"q": "  ALPHA  "}, {STAFF, SUSPENDED}),
        ({"q": "alpha", "status": "active"}, {STAFF}),
        ({"q": "alpha", "status": "suspended"}, {SUSPENDED}),
        ({"q": "Alpha target"}, {SUSPENDED}),
        ({"q": "lpha"}, set()),
        ({"q": "%"}, set()),
    ]:
        status, page, _ = request("GET", PATH + "?" + urllib.parse.urlencode(query), token=token)
        assert status == 200 and {user["id"] for user in page["users"]} == expected


def revoked():
    """A still-active session loses staff access on the next Gateway validation."""
    token = json.loads(STATE.read_text())["access_token"]
    status, body, headers = request("GET", PATH, token=token)
    assert status == 403 and body == {"detail": "Platform staff required"}
    assert headers["Cache-Control"] == "no-store"


def logout():
    """Logout prevents a previously issued staff access token from listing accounts."""
    session = json.loads(STATE.read_text())
    status, _, _ = request(
        "DELETE",
        "/api/v1/users/sessions/current",
        {
            "refresh_token": session["refresh_token"],
        },
    )
    assert status == 204, "Fixture logout failed"
    assert request("GET", PATH, token=session["access_token"])[0] == 401
    session = login("alpha-staff@example.test")
    STATE.write_text(json.dumps(session))


def suspended():
    """Gateway rejects the suspended actor's earlier token and new login attempt."""
    token = json.loads(STATE.read_text())["access_token"]
    assert request("GET", PATH, token=token)[0] == 401
    assert (
        request(
            "POST",
            "/api/v1/users/sessions",
            {
                "email": "alpha-staff@example.test",
                "password": "administrative-test-only-password",
                "refresh_token_delivery": "body",
            },
        )[0]
        == 401
    )


if __name__ == "__main__":
    action = sys.argv[1]
    if action == "prepare":
        prepare(sys.argv[2:])
    else:
        {"verify": verify, "revoked": revoked, "logout": logout, "suspended": suspended}[action]()
