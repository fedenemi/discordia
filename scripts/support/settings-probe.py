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
import struct
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
import zlib
from pathlib import Path
from uuid import uuid4

SUPPORT = Path(__file__).resolve().parent
BAN = runpy.run_path(str(SUPPORT / "server-ban-probe.py"))
ADMIN = runpy.run_path(str(SUPPORT / "admin-server-list-probe.py"))
STATE = Path("/test-state/settings.json")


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


def configure_test_service(name, service):
    """Keep provider work private and readiness viable on a shared development host.

    Never send acceptance uploads to a real Cloudinary account. Scheduler counts
    and startup grace address observed competing-stack startup failures without
    weakening readiness probes or changing application request timeouts. These
    policies belong only to the generated disposable Compose definition.
    """
    if "healthcheck" in service:
        service["healthcheck"]["start_period"] = "120s"
    if name == "rabbitmq":
        service["environment"].update(
            {
                "RABBITMQ_SERVER_ADDITIONAL_ERL_ARGS": "+S 2:2 +SDcpu 1 +SDio 1",
                "RABBITMQ_CTL_ERL_ARGS": "+S 1:1 +SDcpu 1 +SDio 1",
            }
        )
    if name == "servers":
        service["environment"].update(
            {
                name: ""
                for name in ("CLOUDINARY_CLOUD_NAME", "CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET")
            }
        )


def prepare(arguments):
    """Isolate both issue images and all runtime resources before local-up starts."""
    source, target, servers, communications, state, project, infra, private = arguments
    BAN["prepare"]([source, target, servers, state, project])
    document = json.loads(Path(target).read_text())
    private_root, infra_root = Path(private), Path(infra)
    private_infra(infra_root, private_root, Path(target))
    for service_name, service in document["services"].items():
        configure_test_service(service_name, service)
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
        ({"settings_version": "2", "name": "Unsaved", "banner_action": "replace"}, 422),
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


def png(width, height):
    """Build a small real RGB PNG without adding a runtime-test dependency."""

    def chunk(kind, payload):
        return (
            struct.pack("!I", len(payload))
            + kind
            + payload
            + struct.pack("!I", zlib.crc32(kind + payload))
        )

    pixels = (b"\0" + b"\x19\x4b\x7d" * width) * height
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack("!IIBBBBB", width, height, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(pixels))
        + chunk(b"IEND", b"")
    )


def replace_media(owner, server, revision, *, expected=200, invalid_banner=False):
    """Send real binary multipart bytes through the protected Gateway path."""
    boundary = "settings-" + uuid4().hex
    parts = []
    fields = {
        "settings_version": revision,
        "name": "Media saved through Gateway",
        "icon_action": "replace",
        "banner_action": "replace",
    }
    for key, value in fields.items():
        parts.append(
            (
                f'--{boundary}\r\nContent-Disposition: form-data; name="{key}"\r\n\r\n{value}\r\n'
            ).encode()
        )
    for kind, content in (
        ("icon", png(32, 32)),
        ("banner", png(1200, 1200 if invalid_banner else 400)),
    ):
        parts.append(
            (
                f'--{boundary}\r\nContent-Disposition: form-data; name="{kind}"; '
                f'filename="{kind}.png"\r\nContent-Type: image/png\r\n\r\n'
            ).encode()
            + content
            + b"\r\n"
        )
    body = b"".join(parts) + f"--{boundary}--\r\n".encode()
    operation = urllib.request.Request(
        ADMIN["GATEWAY"] + f"/api/v1/servers/{server}/settings",
        data=body,
        method="PATCH",
        headers={
            "Authorization": f"Bearer {owner}",
            "Content-Type": f"multipart/form-data; boundary={boundary}",
        },
    )
    try:
        response = urllib.request.urlopen(operation, timeout=10)
    except urllib.error.HTTPError as error:
        response = error
    with response:
        assert response.status == expected, f"Unexpected multipart status: {response.status}"
        assert response.headers.get("Cache-Control") == "no-store"
        return json.loads(response.read())


def member_reads(member, server, saved):
    """Compare both stored projections and the exact bytes at the image origin."""
    detail = request("GET", f"/api/v1/servers/{server}", member)["server"]
    listing = request("GET", "/api/v1/servers", member)["servers"][0]
    for field in ("name", "icon_url", "banner_url", "settings_version"):
        assert detail[field] == listing[field] == saved[field]
    for field, content in (("icon_url", png(32, 32)), ("banner_url", png(1200, 400))):
        if saved[field] is not None:
            path = urllib.parse.urlsplit(saved[field]).path
            with urllib.request.urlopen("http://cdn:8000" + path, timeout=5) as response:
                assert response.read() == content


def verify_media(owner, member, server):
    """Prove changed, rejected, removed and checked-noop saves via real sessions."""
    path = f"/api/v1/servers/{server}/settings"
    saved = replace_media(owner, server, "2")
    assert saved["settings_version"] == "3"
    assert saved["icon_url"] != saved["banner_url"]
    member_reads(member, server, saved)
    replace_media(owner, server, "3", invalid_banner=True, expected=422)
    replace_media(member, server, "3", expected=403)
    replace_media(owner, server, "2", expected=409)
    assert request("GET", path, owner) == saved
    removed = request(
        "PATCH",
        path,
        owner,
        {"settings_version": "3", "icon_action": "remove", "banner_action": "remove"},
    )
    assert removed["icon_url"] is removed["banner_url"] is None
    assert removed["settings_version"] == "4"
    assert (
        request(
            "PATCH",
            path,
            owner,
            {"settings_version": "4", "icon_action": "remove", "banner_action": "remove"},
        )
        == removed
    )
    member_reads(member, server, removed)
    saved = replace_media(owner, server, "4")
    assert saved["settings_version"] == "5"
    member_reads(member, server, saved)
    STATE.write_text(json.dumps({"server_id": server}))


def verify_provider_failure():
    """A confirmed upload rejection preserves name, references, revision and bytes."""
    owner, member = login("owner"), login("member")
    server = json.loads(STATE.read_text())["server_id"]
    path = f"/api/v1/servers/{server}/settings"
    before = request("GET", path, owner)
    before = request(
        "PATCH",
        path,
        owner,
        {"settings_version": before["settings_version"], "name": "Before provider failure"},
    )
    result = replace_media(owner, server, before["settings_version"], expected=502)
    assert result == {"detail": "Server settings upload failed"}
    assert request("GET", path, owner) == before
    member_reads(member, server, before)


def verify_provider_recovery():
    """The same existing configuration can save new immutable objects after recovery."""
    owner, member = login("owner"), login("member")
    server = json.loads(STATE.read_text())["server_id"]
    before = request("GET", f"/api/v1/servers/{server}/settings", owner)
    saved = replace_media(owner, server, before["settings_version"])
    assert int(saved["settings_version"]) == int(before["settings_version"]) + 1
    assert saved["icon_url"] != before["icon_url"]
    assert saved["banner_url"] != before["banner_url"]
    member_reads(member, server, saved)
    # Old immutable objects remain readable even after their references change.
    for field in ("icon_url", "banner_url"):
        old_path = urllib.parse.urlsplit(before[field]).path
        with urllib.request.urlopen("http://cdn:8000" + old_path, timeout=5) as response:
            assert response.status == 200


def provider_override(arguments):
    """Reject writes in this disposable CDN without changing Servers or real secrets.

    A stopped container can stall DNS past Gateway's deadline. A deliberately
    different synthetic upload credential returns a prompt provider rejection,
    testing the confirmed 502 contract while leaving public image reads intact.
    The runner restores the original private definition after this phase.
    """
    Path(arguments[0]).write_text(
        json.dumps(
            {
                "services": {
                    "cdn": {
                        "environment": {"CDN_UPLOAD_CREDENTIAL": "dis306-test-only-rejected-upload"}
                    }
                }
            }
        )
    )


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
        await asyncio.to_thread(verify_media, owner, member, server)
        await channel.send(json.dumps(subscribe))
        after = await BAN["receive"](channel, "server.navigation.ready.v1")
        assert before == after, "A name save changed navigation access revision"
    print(
        "Gateway atomic name/media persistence, second-member reload, denials, "
        "conflicts and navigation compatibility passed"
    )


if __name__ == "__main__":
    if sys.argv[1] == "prepare":
        prepare(sys.argv[2:])
    elif sys.argv[1] == "verify":
        asyncio.run(verify())
    elif sys.argv[1] == "ready":
        raise SystemExit(0 if ready(sys.argv[2:]) else 1)
    elif sys.argv[1] == "provider-failure":
        verify_provider_failure()
    elif sys.argv[1] == "provider-recovery":
        verify_provider_recovery()
    elif sys.argv[1] == "provider-override":
        provider_override(sys.argv[2:])
    else:
        raise SystemExit("Unknown settings probe stage")
