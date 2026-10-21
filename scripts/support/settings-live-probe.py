"""Prove settings notices using real Gateway sessions and disposable Servers saves.

The host configures DIS-305's existing isolation support, then this probe runs in
the isolated Communications container. Credentials stay in memory; evidence contains
only protocol controls, revisions and safe test observations.
"""

import asyncio
import json
import re
import runpy
import socket
import subprocess
import sys
import urllib.parse
from pathlib import Path
from uuid import uuid4


def configure(path):
    """Mount only this probe into the already isolated DIS-305 runtime definition."""
    document = json.loads(Path(path).read_text())
    document["services"]["communications"]["volumes"].append(
        {
            "type": "bind",
            "source": str(Path(__file__).resolve()),
            "target": "/settings-live-probe.py",
            "read_only": True,
        }
    )
    Path(path).write_text(json.dumps(document))
    select_ports(Path(path).parent / "infra" / ".env")


def select_ports(path):
    """Avoid Docker-published ports that WSL's host bind probe cannot always see.

    These ports belong only to the private local-up fixture. Kernel-selected ports
    also avoid collisions between independent probes sharing the usual test range.
    """
    published = subprocess.check_output(["docker", "ps", "--format", "{{.Ports}}"], text=True)
    allocated = {int(port) for port in re.findall(r":(\d+)->", published)}
    content = path.read_text()
    for name in ("GATEWAY", "WEB", "CDN"):
        while True:
            with socket.socket() as candidate:
                candidate.bind(("0.0.0.0", 0))
                port = candidate.getsockname()[1]
            if port not in allocated:
                allocated.add(port)
                break
        content = re.sub(rf"^{name}_PORT=.*$", f"{name}_PORT={port}", content, flags=re.MULTILINE)
    path.write_text(content)


def create_server(request, owner, member=None):
    """Create optional membership without opening a server detail or channel view."""
    result = request(
        "POST",
        "/api/v1/servers",
        owner,
        {"name": "Unopened settings scope", "request_id": str(uuid4())},
        expected=201,
    )
    server = result["server"]["id"]
    if member is not None:
        invitation = request(
            "POST", f"/api/v1/servers/{server}/invitations", owner, {}, expected=201
        )
        bearer = urllib.parse.parse_qs(urllib.parse.urlsplit(invitation["invite_url"]).fragment)[
            "token"
        ][0]
        request(
            "POST", "/api/v1/servers/invitations/redeem", member, {"token": bearer}, expected=201
        )
    return server


async def receive(channel):
    """Bound raw-frame assertions; unexpected feedback must fail the live proof."""
    return json.loads(await asyncio.wait_for(channel.recv(), 10))


async def baseline(channel, servers, denied, evidence):
    """Require independent per-scope results before any real mutation is attempted."""
    await channel.send(
        json.dumps({"type": "server.settings.subscribe.v1", "server_ids": [*servers, denied]})
    )
    results = [await receive(channel) for _ in range(3)]
    expected = [
        {"type": "server.settings.ready.v1", "server_id": server, "settings_version": "1"}
        for server in servers
    ]
    expected.append({"type": "server.settings.unavailable.v1", "server_id": denied})
    assert sorted(results, key=lambda f: f["server_id"]) == sorted(
        expected, key=lambda f: f["server_id"]
    )
    evidence.extend(results)


async def verify():
    """Prove two-instance delivery, unopened scopes, HTTP recovery and access withdrawal.

    The shell controller verifies one established Gateway connection on each backend
    before permitting saves. No process header or client-side mock substitutes for
    the real broker copy. A later ban withdraws both already-open sockets.
    """
    from websockets.asyncio.client import connect

    support = runpy.run_path("/test-support/settings-probe.py")
    request = support["request"]
    owner, member, opened = await asyncio.to_thread(support["bootstrap"])
    unopened = await asyncio.to_thread(create_server, request, owner, member)
    denied = await asyncio.to_thread(create_server, request, owner)
    # Only the first server has a detail read before subscription.
    await asyncio.to_thread(request, "GET", f"/api/v1/servers/{opened}", member)
    evidence = []
    async with connect(
        "ws://gateway:8000/ws", additional_headers={"Authorization": f"Bearer {member}"}
    ) as first:
        assert await receive(first) == {"type": "connected"}
        async with connect(
            "ws://gateway:8000/ws", subprotocols=["discordia.auth.v1", f"discordia.jwt.{member}"]
        ) as second:
            assert await receive(second) == {"type": "connected"}
            for channel in (first, second):
                await baseline(channel, [opened, unopened], denied, evidence)
            await controller_barrier()
            await verify_saves(
                request, owner, member, [opened, unopened], (first, second), evidence
            )
            await verify_denied(request, owner, denied, (first, second))
            await verify_reconnect(connect, member, unopened, evidence)
            await verify_ban(request, owner, opened, (first, second))
    await verify_after_ban(connect, member, opened, unopened, evidence)
    await verify_reconnect(connect, owner, opened, evidence)
    Path("/test-state/settings-live-evidence.json").write_text(json.dumps(evidence, indent=2))
    print(
        "Two real Gateway instances: ready ordering, opened/unopened saves, HTTP readback, "
        "denial, reconnect and ban eviction passed"
    )


async def verify_saves(request, owner, member, servers, channels, evidence):
    """Check each committed revision on both sockets before authoritative HTTP readback."""
    for server in servers:
        saved = await asyncio.to_thread(
            request,
            "PATCH",
            f"/api/v1/servers/{server}/settings",
            owner,
            {"settings_version": "1", "name": f"Live saved {server[:8]}"},
        )
        for channel in channels:
            notice = await receive(channel)
            assert notice == {
                "type": "server.settings.invalidated.v1",
                "server_id": server,
                "settings_version": saved["settings_version"],
            }
            evidence.append(notice)
        detail = await asyncio.to_thread(request, "GET", f"/api/v1/servers/{server}", member)
        assert detail["server"]["name"] == saved["name"]
        assert detail["server"]["settings_version"] == saved["settings_version"]


async def verify_denied(request, owner, denied, channels):
    """A real save must remain invisible to sockets denied that scope."""
    # A real change to the denied server must not produce a notice.
    await asyncio.to_thread(
        request,
        "PATCH",
        f"/api/v1/servers/{denied}/settings",
        owner,
        {"settings_version": "1", "name": "Denied save"},
    )
    for channel in channels:
        with_no_notice = asyncio.create_task(channel.recv())
        done, _ = await asyncio.wait({with_no_notice}, timeout=0.5)
        assert not done, "Denied scope received a notice"
        with_no_notice.cancel()
        await asyncio.gather(with_no_notice, return_exceptions=True)


async def verify_ban(request, owner, opened, channels):
    """A real membership ban withdraws both existing authenticated sockets."""
    from websockets.exceptions import ConnectionClosed

    await asyncio.to_thread(
        request,
        "POST",
        f"/api/v1/servers/{opened}/bans",
        owner,
        {
            "user_id": "00000000-0000-4000-8000-000000003052",
            "reason": "Live test",
            "request_id": str(uuid4()),
        },
        expected=201,
    )
    for channel in channels:
        try:
            while True:
                await receive(channel)
        except ConnectionClosed:
            assert channel.close_code == 1008


async def controller_barrier():
    """Keep both sockets open while the host verifies their separate backend ownership."""
    Path("/test-state/settings-subscribed").touch()
    async with asyncio.timeout(15):
        while not Path("/test-state/settings-instances-verified").exists():
            await asyncio.sleep(0.1)


async def verify_after_ban(connect, token, denied, retained, evidence):
    """Re-admit unrelated membership while withholding the banned server scope."""
    async with connect(
        "ws://gateway:8000/ws", additional_headers={"Authorization": f"Bearer {token}"}
    ) as channel:
        assert await receive(channel) == {"type": "connected"}
        await channel.send(
            json.dumps(
                {
                    "type": "server.settings.subscribe.v1",
                    "server_ids": [denied, retained],
                }
            )
        )
        results = [await receive(channel), await receive(channel)]
        expected = [
            {"type": "server.settings.unavailable.v1", "server_id": denied},
            {"type": "server.settings.ready.v1", "server_id": retained, "settings_version": "2"},
        ]
        assert sorted(results, key=lambda f: f["server_id"]) == sorted(
            expected, key=lambda f: f["server_id"]
        )
        evidence.extend(results)


async def verify_reconnect(connect, token, server, evidence):
    """Reconnect through Gateway and require a fresh current authorized revision."""
    async with connect(
        "ws://gateway:8000/ws", additional_headers={"Authorization": f"Bearer {token}"}
    ) as channel:
        assert await receive(channel) == {"type": "connected"}
        await channel.send(
            json.dumps({"type": "server.settings.subscribe.v1", "server_ids": [server]})
        )
        ready = await receive(channel)
        assert ready == {
            "type": "server.settings.ready.v1",
            "server_id": server,
            "settings_version": "2",
        }
        evidence.append(ready)


if __name__ == "__main__":
    if sys.argv[1] == "configure":
        configure(sys.argv[2])
    elif sys.argv[1] == "verify":
        asyncio.run(verify())
    else:
        raise SystemExit("Unknown live settings probe stage")
