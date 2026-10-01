"""Prepare an isolated Compose stack and assert the administrative HTTP contract.

This test fixture uses real Users session validation and the real Servers image.
Tokens remain in memory or a private temporary file, never test output. Generated
Compose configuration removes unrelated dependencies without changing Infra files.
"""

import json
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from uuid import uuid4

GATEWAY = "http://gateway:8000"
STATE = Path("/test-state/staff-session.json")


def prepare(arguments):
    """Isolate names, ports and images so tests cannot attach to an existing stack.

    The supplied Compose definition is read-only input. External networks and
    volumes are rejected; databases use the original test definition's tmpfs.
    The existing backend credential is configured with a disposable test value.
    """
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
        "servers-db-test",
        "servers-db-bootstrap-test",
        "servers-migrations-test",
        "servers",
        "gateway",
        "identity-echo",
    }
    services = {name: value for name, value in config["services"].items() if name in names}
    _isolate_services(services, repository, state, project)
    config["services"] = services
    config.pop("name", None)
    config.pop("volumes", None)
    Path(target).write_text(json.dumps(config))


def _isolate_services(services, repository, state, project):
    """Run only the owners of this HTTP boundary, retaining their migration jobs."""
    for name, service in services.items():
        for port in service.get("ports", []):
            port.update(published="0", host_ip="127.0.0.1")
        if "build" in service:
            owner = (
                "servers"
                if name.startswith("servers")
                else "users"
                if name.startswith("users")
                else "gateway"
            )
            service["image"] = f"{project}-{owner}:test"
            if owner == "servers":
                service["build"]["context"] = repository
        if name == "identity-echo":
            service["image"] = f"{project}-users:test"
    services["identity-echo"]["networks"]["default"]["aliases"] = [
        "communications",
        "communications-replica",
        "notifications",
    ]
    services["servers"]["depends_on"] = {
        "servers-migrations-test": {"condition": "service_completed_successfully"}
    }
    credential = str(uuid4())
    for name in ("servers", "users"):
        environment = services[name]["environment"]
        for key in list(environment):
            if key.startswith(("RABBITMQ_", "CDN_", "CLOUDINARY_")):
                del environment[key]
        environment["GATEWAY_SERVICE_CREDENTIAL"] = credential
    services["users"]["environment"]["SESSION_REVOCATION_PUBLISHER_ENABLED"] = "false"
    services["users"]["environment"]["RECOVERY_PUBLISHER_ENABLED"] = "false"
    services["users"]["environment"]["RECOVERY_ENABLED"] = "false"
    services["gateway"]["environment"]["DISCORDIA_BACKEND_SERVICE_CREDENTIAL"] = credential
    services["servers"]["volumes"] = [
        {
            "type": "bind",
            "source": str(Path(repository) / "scripts/support"),
            "target": "/test-support",
            "read_only": True,
        },
        {"type": "bind", "source": state, "target": "/test-state"},
    ]


def request(method, path, payload=None, token=None, extra_headers=None, origin=GATEWAY):
    """Return HTTP results without emitting session credentials or private payloads."""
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
        return response.status, json.loads(response.read()), response.headers


def login(email):
    """Obtain a native-delivery test session through Gateway's public login route."""
    status, body, _ = request(
        "POST",
        "/api/v1/users/sessions",
        {
            "email": email,
            "password": "administrative-test-only-password",
            "refresh_token_delivery": "body",
        },
    )
    assert status == 201, "Fixture login failed"
    return body["access_token"]


def verify():
    """Prove global visibility, bounded paging, prefix search and header replacement."""
    staff = login("staff-list@example.test")
    owner = login("owner-list@example.test")
    created = []
    for name in ("Discordia Alpha", "Discordia Beta", "Other"):
        status, body, _ = request(
            "POST", "/api/v1/servers", {"name": name, "request_id": str(uuid4())}, owner
        )
        assert status == 201, "Fixture server creation failed"
        created.append(body["server"]["id"])
    path = "/api/v1/servers/admin"
    assert request("GET", path)[0] == 401
    assert request("GET", path, token=owner)[0] == 403
    assert (
        request(
            "GET",
            path,
            token=owner,
            extra_headers={
                "X-Discordia-Is-Staff": "true",
                "X-Discordia-User-Id": "00000000-0000-4000-8000-000000000241",
            },
        )[0]
        == 403
    )
    assert (
        request(
            "GET",
            path,
            extra_headers={"X-Discordia-Is-Staff": "true", "X-Discordia-User-Id": str(uuid4())},
            origin="http://servers:8000",
        )[0]
        == 401
    )
    _assert_pages(staff, created)
    query = urllib.parse.urlencode({"q": "  dIS  "})
    status, page, headers = request("GET", path + "?" + query, token=staff)
    assert status == 200 and headers["Cache-Control"] == "no-store"
    assert {server["id"] for server in page["servers"]} == set(created[:2])
    STATE.write_text(json.dumps({"token": staff}))
    STATE.chmod(0o600)


def _assert_pages(staff, created):
    """Traverse both real pages and verify only the approved metadata is exposed."""
    path = "/api/v1/servers/admin?limit=2"
    status, first, headers = request("GET", path, token=staff)
    assert status == 200 and headers["Cache-Control"] == "no-store"
    assert len(first["servers"]) == 2 and first["next_cursor"] == first["servers"][-1]["id"]
    status, last, _ = request("GET", path + "&cursor=" + first["next_cursor"], token=staff)
    assert status == 200 and len(last["servers"]) == 1 and last["next_cursor"] is None
    servers = first["servers"] + last["servers"]
    assert [server["id"] for server in servers] == created[::-1]
    for server in servers:
        assert set(server) == {"id", "name", "member_count", "created_at"}
        assert server["member_count"] == 1
    assert request("GET", path + "&cursor=" + str(uuid4()), token=staff)[0] == 422


def revoked():
    """The same still-valid session must lose staff access on its next request."""
    token = json.loads(STATE.read_text())["token"]
    status, body, headers = request("GET", "/api/v1/servers/admin", token=token)
    assert status == 403 and body["detail"] == "Platform staff required"
    assert headers["Cache-Control"] == "no-store"


if __name__ == "__main__":
    action = sys.argv[1]
    if action == "prepare":
        prepare(sys.argv[2:])
    elif action == "verify":
        verify()
    elif action == "revoked":
        revoked()
    else:
        raise ValueError("Unknown administrative listing test action")
