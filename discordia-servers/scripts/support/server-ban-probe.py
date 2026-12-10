"""Verify the ban boundary using disposable real sessions and owned runtime state.

Preparation isolates an existing local Compose definition, including its data
volumes, ports and image tags. Runtime requests use Gateway exclusively; tokens
and invitation bearers stay in memory or a private file and never enter output.
Database evidence is collected separately by the runner from its own containers.
"""

import asyncio
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from contextlib import AsyncExitStack
from pathlib import Path
from uuid import uuid4

STATE = Path("/test-state/ban.json")
MEMBER = "00000000-0000-4000-8000-000000002122"


def prepare(arguments):
    """Keep the supplied definition read-only and isolate every mutable resource.

    Servers and its migration job use the issue worktree. Other owners use the
    definition's current contexts. The local-up entrypoint starts this generated
    project; no running project's containers, images or data volumes are replaced.
    """
    source, target, repository, state, project = arguments
    document = json.loads(Path(source).read_text())
    document["name"] = project
    for name, volume in document.get("volumes", {}).items():
        volume.update(external=False, name=f"{project}_{name}")
    for network in document.get("networks", {}).values():
        if network.get("external"):
            raise ValueError("External runtime networks are unsupported")
        network.pop("name", None)
    images = {}
    built_images = set()
    for name, service in document["services"].items():
        if service.get("container_name"):
            raise ValueError("Fixed container names are unsupported")
        for port in service.get("ports", []):
            port.update(published="0", host_ip="127.0.0.1")
        if "build" in service:
            image = service["image"]
            images.setdefault(image, f"{project}-{image.split(':')[0]}:test")
            service["image"] = images[image]
            if name in {"servers", "servers-migrations"}:
                service["build"]["context"] = repository
            # Service and migration jobs share one image; Bake must export it once.
            if image in built_images:
                service.pop("build")
            built_images.add(image)
    probe = str(Path(__file__).resolve())
    document["services"]["communications"]["volumes"] = [
        {"type": "bind", "source": state, "target": "/test-state"},
        {"type": "bind", "source": probe, "target": "/test-support/ban.py", "read_only": True},
    ]
    Path(target).write_text(json.dumps(document))
    Path(target).chmod(0o600)


def request(method, path, token=None, body=None, *, expected=200, extra_headers=None):
    """Use real Gateway session enforcement without logging credential-bearing data."""
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    headers.update(extra_headers or {})
    operation = urllib.request.Request(
        "http://gateway:8000" + path,
        method=method,
        data=json.dumps(body).encode() if body is not None else None,
        headers=headers,
    )
    try:
        response = urllib.request.urlopen(operation, timeout=15)
    except urllib.error.HTTPError as error:
        response = error
    with response:
        assert response.status == expected, f"Unexpected status for {method} {path}"
        if path.startswith("/api/v1/servers/") and "/bans" in path:
            assert response.headers.get("Cache-Control") == "no-store", "Ban response cached"
        raw = response.read()
        return json.loads(raw) if raw else None


def login(name):
    result = request(
        "POST",
        "/api/v1/users/sessions",
        body={
            "email": f"ban-{name}@example.test",
            "password": "ban-runtime-test-only-password",
            "refresh_token_delivery": "body",
        },
        expected=201,
    )
    return result["access_token"]


def bootstrap():
    """Create and join through public APIs, retaining only private probe state."""
    owner, member = login("owner"), login("member")
    created = request(
        "POST",
        "/api/v1/servers",
        owner,
        {
            "name": "Ban runtime verification",
            "request_id": str(uuid4()),
        },
        expected=201,
    )
    server = created["server"]["id"]
    invitation = request("POST", f"/api/v1/servers/{server}/invitations", owner, {}, expected=201)
    token = urllib.parse.parse_qs(urllib.parse.urlsplit(invitation["invite_url"]).fragment)[
        "token"
    ][0]
    joined = request(
        "POST", "/api/v1/servers/invitations/redeem", member, {"token": token}, expected=201
    )
    text = next(channel["id"] for channel in created["channels"] if channel["kind"] == "text")
    state = {
        "owner": owner,
        "member": member,
        "server_id": server,
        "token": token,
        "membership_id": joined["membership_id"],
        "channel_id": text,
    }
    with open(STATE, "w", opener=lambda path, flags: os.open(path, flags, 0o600)) as output:
        json.dump(state, output)
    print("Gateway login, server creation and invitation join passed")


async def receive(socket, kind):
    """Bound waiting and suppress unrelated channel events without printing payloads."""
    async with asyncio.timeout(30):
        while True:
            event = json.loads(await socket.recv())
            if event.get("type") == kind:
                return event


async def expect_evicted(socket):
    """Require the existing membership-removal error and policy socket closure."""
    from websockets.exceptions import ConnectionClosed

    event = await receive(socket, "error")
    assert event["code"] == "forbidden" and event["message"] == "Access revoked"
    async with asyncio.timeout(30):
        try:
            await socket.recv()
        except ConnectionClosed as closed:
            assert closed.rcvd is not None and closed.rcvd.code == 1008, "Wrong eviction code"
        else:
            raise AssertionError("Membership-removal socket remained open")


def verify_http(state):
    """Check current access, retained retries, safe conflicts and forged identity."""
    path = f"/api/v1/servers/{state['server_id']}/bans"
    body = {"user_id": MEMBER, "request_id": state["request_id"], "reason": "Runtime proof"}
    replay = request("POST", path, state["owner"], body)
    current = request("GET", f"{path}/{MEMBER}/current", state["owner"])
    assert replay == current and replay["id"] == state["ban_id"], "Retained ban mismatch"
    catalog = request("GET", f"{path}?limit=1", state["owner"])
    assert catalog == {"server_id": state["server_id"], "bans": [current], "next_cursor": None}, (
        "Active ban missing from catalog"
    )
    request("GET", path, state["member"], expected=404)
    request("POST", path, state["owner"], body | {"request_id": str(uuid4())}, expected=409)
    denied = request(
        "POST",
        "/api/v1/servers/invitations/redeem",
        state["member"],
        {"token": state["token"]},
        expected=404,
    )
    assert denied == {"detail": "Invitation unavailable"}
    request("GET", f"/api/v1/servers/{state['server_id']}", state["member"], expected=404)
    request(
        "GET",
        f"{path}/{MEMBER}/current",
        state["member"],
        expected=404,
        extra_headers={"X-Discordia-User-Id": "00000000-0000-4000-8000-000000002121"},
    )


async def verify():
    """Observe real broker eviction for two sockets while the owner's stays usable."""
    from websockets.asyncio.client import connect

    state = json.loads(STATE.read_text())
    async with AsyncExitStack() as stack:
        sockets = []
        for token in (state["owner"], state["member"], state["member"]):
            socket = await stack.enter_async_context(
                connect(
                    "ws://gateway:8000/ws", additional_headers={"Authorization": f"Bearer {token}"}
                )
            )
            await receive(socket, "connected")
            sockets.append(socket)
        for socket in sockets:
            await socket.send(json.dumps({"type": "subscribe", "channel_id": state["channel_id"]}))
            await receive(socket, "subscribed")
        state["request_id"] = str(uuid4())
        result = await asyncio.to_thread(
            request,
            "POST",
            f"/api/v1/servers/{state['server_id']}/bans",
            state["owner"],
            {"user_id": MEMBER, "request_id": state["request_id"], "reason": "Runtime proof"},
            expected=201,
        )
        state["ban_id"] = result["id"]
        await asyncio.gather(*(expect_evicted(socket) for socket in sockets[1:]))
        await asyncio.to_thread(verify_http, state)
        await sockets[0].send(
            json.dumps(
                {
                    "type": "send_message",
                    "server_id": state["server_id"],
                    "channel_id": state["channel_id"],
                    "client_message_id": str(uuid4()),
                    "content": "Owner remains authorized",
                }
            )
        )
        await receive(sockets[0], "message_ack")
    STATE.write_text(json.dumps(state))
    print("Gateway ban, exact retry, conflict, invitation denial and two socket evictions passed")


def verify_revocation():
    """Lift exactly one ban through Gateway while retaining its first audit result.

    Joining is a later stage so the runner can prove that revocation itself adds
    no membership, version or outbox state and leaves Notifications inactive.
    """
    state = json.loads(STATE.read_text())
    path = f"/api/v1/servers/{state['server_id']}/bans/{state['ban_id']}"
    request(
        "DELETE",
        path,
        state["member"],
        expected=404,
        extra_headers={"X-Discordia-User-Id": "00000000-0000-4000-8000-000000002121"},
    )
    revoked = request("DELETE", path, state["owner"])
    assert revoked["id"] == state["ban_id"] and revoked["revoked_at"] is not None
    assert revoked["revoked_by_user_id"] == "00000000-0000-4000-8000-000000002121"
    assert request("DELETE", path, state["owner"]) == revoked, "Revocation audit changed on replay"
    catalog = request("GET", f"/api/v1/servers/{state['server_id']}/bans", state["owner"])
    assert catalog == {"server_id": state["server_id"], "bans": [], "next_cursor": None}, (
        "Revoked ban remained in catalog"
    )
    request(
        "DELETE",
        f"/api/v1/servers/{state['server_id']}/bans/{uuid4()}",
        state["owner"],
        expected=404,
    )
    request(
        "GET",
        f"/api/v1/servers/{state['server_id']}/bans/{MEMBER}/current",
        state["owner"],
        expected=404,
    )
    request("GET", f"/api/v1/servers/{state['server_id']}", state["member"], expected=404)
    state["revoked_ban"] = revoked
    STATE.write_text(json.dumps(state))
    print("Gateway revocation, unchanged retry audit and absent membership passed")


async def verify_rejoin():
    """Rejoin using the original valid invitation and prove fresh realtime access.

    Replaying ban creation returns the revoked record even after the new membership
    exists. Only redemption creates this incarnation and its normal projection event.
    """
    from websockets.asyncio.client import connect

    state = json.loads(STATE.read_text())
    joined = await asyncio.to_thread(
        request,
        "POST",
        "/api/v1/servers/invitations/redeem",
        state["member"],
        {"token": state["token"]},
        expected=201,
    )
    assert joined["membership_id"] != state["membership_id"], "Old membership restored"
    state["rejoined_membership_id"] = joined["membership_id"]
    replay = await asyncio.to_thread(
        request,
        "POST",
        f"/api/v1/servers/{state['server_id']}/bans",
        state["owner"],
        {"user_id": MEMBER, "request_id": state["request_id"], "reason": "Runtime proof"},
    )
    assert replay == state["revoked_ban"], "Old ban command changed rejoined access"
    async with connect(
        "ws://gateway:8000/ws", additional_headers={"Authorization": f"Bearer {state['member']}"}
    ) as socket:
        await receive(socket, "connected")
        await socket.send(json.dumps({"type": "subscribe", "channel_id": state["channel_id"]}))
        await receive(socket, "subscribed")
    STATE.write_text(json.dumps(state))
    print("Gateway invitation rejoin, retained ban-creation retry and fresh socket access passed")


if __name__ == "__main__":
    if sys.argv[1] == "prepare":
        prepare(sys.argv[2:])
    elif sys.argv[1] == "bootstrap":
        bootstrap()
    elif sys.argv[1] == "verify":
        asyncio.run(verify())
    elif sys.argv[1] == "revoke":
        verify_revocation()
    elif sys.argv[1] == "rejoin":
        asyncio.run(verify_rejoin())
    else:
        raise SystemExit("Unknown probe stage")
