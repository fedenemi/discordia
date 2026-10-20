"""Verify settings and navigation compatibility through disposable real Gateway sessions.

Preparation reuses the maintained runtime-isolation helper. A private Infra copy
runs the unchanged local-up entrypoint through healthy service startup, then
cancels its unrelated APK build. The developer's environment, endpoints, keys
and persistent volumes stay intact.
Tokens are held only in memory, never printed or written to source files.
"""

import asyncio
import json
import runpy
import shutil
import socket
import subprocess
import sys
import urllib.parse
from pathlib import Path
from uuid import uuid4

SUPPORT = Path(__file__).resolve().parent
BAN = runpy.run_path(str(SUPPORT / "server-ban-probe.py"))
ADMIN = runpy.run_path(str(SUPPORT / "admin-server-list-probe.py"))


def ready(arguments):
    """Wait for every healthchecked service, excluding unrelated APK packaging.

    The caller owns a separate local-up process group and cancels it once startup
    has established the isolated runtime. This HTTP contract needs real services,
    not a new Android build; failed or missing services never satisfy this gate.
    """
    compose, project = arguments
    expected = {
        name
        for name, service in json.loads(Path(compose).read_text())["services"].items()
        if "healthcheck" in service
    }
    result = subprocess.run(
        ["docker", "compose", "--project-name", project, "-f", compose, "ps", "--format", "json"],
        capture_output=True,
        text=True,
        check=True,
        timeout=8,
    )
    content = result.stdout.strip()
    rows = (
        json.loads(content)
        if content.startswith("[")
        else [json.loads(line) for line in content.splitlines()]
    )
    healthy = {
        row["Service"] for row in rows if row["State"] == "running" and row["Health"] == "healthy"
    }
    return bool(expected) and expected <= healthy


def private_infra(infra, target, compose):
    """Copy startup resources and select private keys and unoccupied client ports.

    local-up now owns its .env file list and Android artifacts. Running it in the
    original checkout could replace a developer runtime even with COMPOSE_FILE
    set, so this fixture gives it its own root and copies no persistent data.
    """
    target.mkdir(mode=0o700)
    for directory in ("scripts", "database-init"):
        shutil.copytree(infra / directory, target / directory)
    content = (infra / ".env").read_text()
    updates = {
        "COMPOSE_FILE": str(compose),
        "COMPOSE_PATH_SEPARATOR": ":",
        "USERS_AUTH_PRIVATE_KEY_PATH": str(target / ".secrets/users/private.pem"),
        "USERS_AUTH_PUBLIC_KEY_PATH": str(target / ".secrets/users/public.pem"),
        "COMMUNICATIONS_MONGODB_KEYFILE_PATH": str(target / ".secrets/mongodb.key"),
    }
    ports = iter(range(18150, 19000))
    for name in ("GATEWAY", "WEB", "CDN"):
        for port in ports:
            with socket.socket() as candidate:
                try:
                    candidate.bind(("127.0.0.1", port))
                except OSError:
                    continue
                updates[f"{name}_HOST_PORT"] = str(port)
                break
        else:
            raise RuntimeError("No isolated client test port is available")
    network = runpy.run_path(str(infra / "scripts/support/local-network.py"))
    environment = target / ".env"
    environment.write_text(network["patch_settings"](content, updates))
    environment.chmod(0o600)
    (target / ".local/android").mkdir(parents=True)


def prepare(arguments):
    """Isolate both issue images and all runtime resources before local-up starts."""
    source, target, servers, communications, state, project, infra, private = arguments
    BAN["prepare"]([source, target, servers, state, project])
    document = json.loads(Path(target).read_text())
    private_root, infra_root = Path(private), Path(infra)
    private_infra(infra_root, private_root, Path(target))
    for service_name, service in document["services"].items():
        if service_name.startswith("communications") and "build" in service:
            service["build"]["context"] = communications
        if service_name == "web" and not Path(service["build"]["context"]).is_dir():
            service["build"]["context"] = str(Path(servers).parents[2] / "discordia-app")
        if service_name in {"gateway", "web", "cdn"}:
            service["ports"] = []
        for mount in service.get("volumes", []):
            path = Path(mount.get("source", ""))
            if mount.get("target") == "/run/discordia-keyfile/source":
                mount["source"] = str(private_root / ".secrets/mongodb.key")
            elif path.is_relative_to(infra_root / ".local"):
                mount["source"] = str(private_root / path.relative_to(infra_root))
    for secret in document.get("secrets", {}).values():
        if "file" in secret and Path(secret["file"]).name in {"private.pem", "public.pem"}:
            secret["file"] = str(private_root / ".secrets/users" / Path(secret["file"]).name)
    document["services"]["communications"]["volumes"] = [
        {"type": "bind", "source": state, "target": "/test-state"},
        {"type": "bind", "source": str(SUPPORT), "target": "/test-support", "read_only": True},
    ]
    Path(target).write_text(json.dumps(document))


def request(method, path, token=None, body=None, *, expected=200, extra_headers=None):
    """Check safe HTTP outcomes and caching without logging protected payloads."""
    status, result, headers = ADMIN["request"](
        method, path, payload=body, token=token, extra_headers=extra_headers
    )
    assert status == expected, f"Unexpected {method} status: {status}"
    if path.endswith("/settings"):
        assert headers.get("Cache-Control") == "no-store", "Settings response cached"
    return result


def login(name):
    """Use real Users authentication instead of forging Gateway identity headers."""
    response = request(
        "POST",
        "/api/v1/users/sessions",
        body={
            "email": f"settings-{name}@example.test",
            "password": "settings-runtime-test-only-password",
            "refresh_token_delivery": "body",
        },
        expected=201,
    )
    return response["access_token"]


def bootstrap():
    """Create and join through Gateway, keeping invitation bearers in memory only."""
    owner, member = login("owner"), login("member")
    created = request(
        "POST",
        "/api/v1/servers",
        owner,
        {
            "name": "Settings runtime",
            "request_id": str(uuid4()),
        },
        expected=201,
    )
    server = created["server"]["id"]
    invitation = request("POST", f"/api/v1/servers/{server}/invitations", owner, {}, expected=201)
    bearer = urllib.parse.parse_qs(urllib.parse.urlsplit(invitation["invite_url"]).fragment)[
        "token"
    ][0]
    request("POST", "/api/v1/servers/invitations/redeem", member, {"token": bearer}, expected=201)
    return owner, member, server


def verify_http(owner, member, server):
    """Acknowledge one rename and prove denial/conflicts leave that result intact."""
    path = f"/api/v1/servers/{server}/settings"
    baseline = request("GET", path, owner)
    assert baseline == {
        "server_id": server,
        "name": "Settings runtime",
        "icon_url": None,
        "banner_url": None,
        "settings_version": "1",
    }
    saved = request(
        "PATCH", path, owner, {"settings_version": "1", "name": "  Saved through Gateway  "}
    )
    assert saved == {**baseline, "name": "Saved through Gateway", "settings_version": "2"}
    assert request("PATCH", path, owner, {"settings_version": "2", "name": saved["name"]}) == saved
    for payload, expected in [
        ({"settings_version": "1", "name": "Stale"}, 409),
        ({"settings_version": "2", "name": " "}, 422),
        ({"settings_version": "2", "name": "Unsaved", "banner_action": "remove"}, 422),
    ]:
        request("PATCH", path, owner, payload, expected=expected)
    request("GET", path, member, expected=403)
    request(
        "PATCH",
        path,
        member,
        {"settings_version": "2", "name": "Denied"},
        expected=403,
        extra_headers={"X-Discordia-User-Id": "00000000-0000-4000-8000-000000003051"},
    )
    assert request("GET", path, owner) == saved
    detail = request("GET", f"/api/v1/servers/{server}", member)
    listing = request("GET", "/api/v1/servers", member)
    assert detail["server"]["name"] == listing["servers"][0]["name"] == saved["name"]
    assert detail["server"]["settings_version"] == listing["servers"][0]["settings_version"] == "2"
    assert detail["can_manage_server_settings"] is False


async def verify():
    """Retain an existing navigation watch across extended admission and name save.

    This does not assert the pending settings socket protocol. Navigation ready
    and resubscription use the production Communications parser, which must
    accept Servers' added independent revision without changing its controls.
    """
    from websockets.asyncio.client import connect

    owner, member, server = await asyncio.to_thread(bootstrap)
    async with connect(
        "ws://gateway:8000/ws", additional_headers={"Authorization": f"Bearer {member}"}
    ) as channel:
        await BAN["receive"](channel, "connected")
        subscribe = {"type": "server.navigation.subscribe.v1", "server_id": server}
        await channel.send(json.dumps(subscribe))
        before = await BAN["receive"](channel, "server.navigation.ready.v1")
        await asyncio.to_thread(verify_http, owner, member, server)
        await channel.send(json.dumps(subscribe))
        after = await BAN["receive"](channel, "server.navigation.ready.v1")
        assert before == after, "A name save changed navigation access revision"
    print(
        "Gateway name persistence, second-member reload, denials, "
        "conflicts and navigation compatibility passed"
    )


if __name__ == "__main__":
    if sys.argv[1] == "prepare":
        prepare(sys.argv[2:])
    elif sys.argv[1] == "verify":
        asyncio.run(verify())
    elif sys.argv[1] == "ready":
        raise SystemExit(0 if ready(sys.argv[2:]) else 1)
    else:
        raise SystemExit("Unknown settings probe stage")
