"""Prove channel-only denial across two real Gateway-authenticated processes.

The existing private runtime harness supplies Users accounts, both Communications
images, MongoDB, PostgreSQL and RabbitMQ. Tokens stay in memory. Evidence retains
only safe protocol observations, never credentials or message contents.
"""

import asyncio
import json
import runpy
import sys
from pathlib import Path
from uuid import uuid4


def configure(path):
    """Reuse the existing private port allocator and mount this specific probe."""
    support = runpy.run_path(str(Path(__file__).with_name("settings-live-probe.py")))
    support["configure"](path)
    document = json.loads(Path(path).read_text())
    for mount in document["services"]["communications"]["volumes"]:
        if mount.get("target") == "/settings-live-probe.py":
            mount["source"] = str(Path(__file__).resolve())
    Path(path).write_text(json.dumps(document))


async def receive(socket):
    async with asyncio.timeout(12):
        return json.loads(await socket.recv())


async def subscribed(socket, channel):
    await socket.send(json.dumps({"type": "subscribe", "channel_id": channel}))
    while True:
        frame = await receive(socket)
        if frame.get("type") == "subscribed" and frame.get("channel_id") == channel:
            return
        assert frame.get("type") != "error", "Subscription failed"


async def sent(socket, server, channel, content):
    await socket.send(
        json.dumps(
            {
                "type": "send_message",
                "server_id": server,
                "channel_id": channel,
                "client_message_id": str(uuid4()),
                "content": content,
            }
        )
    )
    while True:
        frame = await receive(socket)
        if frame.get("type") == "message_ack":
            return
        assert frame.get("type") != "error", "Message persistence failed"


async def delivered(socket, channel, forbidden=None):
    while True:
        frame = await receive(socket)
        if frame.get("type") != "message_created":
            continue
        assert frame["channel_id"] != forbidden, "Denied channel leaked protected content"
        if frame["channel_id"] == channel:
            return


async def no_denied_frames(socket, channel):
    """Drain late per-channel deliveries after the retained-channel marker arrived."""
    try:
        async with asyncio.timeout(1):
            while True:
                frame = json.loads(await socket.recv())
                assert not (
                    frame.get("type") == "message_created" and frame.get("channel_id") == channel
                ), "Late denied delivery"
    except TimeoutError:
        pass


async def instances_verified():
    """Let the host verify one established Gateway socket in each actual process."""
    Path("/test-state/settings-subscribed").touch()
    async with asyncio.timeout(20):
        while not Path("/test-state/settings-instances-verified").exists():
            await asyncio.sleep(0.1)


async def verify():
    from websockets.asyncio.client import connect

    support = runpy.run_path("/test-support/settings-probe.py")
    request = support["request"]
    owner, member, server = await asyncio.to_thread(support["bootstrap"])
    navigation = await asyncio.to_thread(request, "GET", f"/api/v1/servers/{server}", owner)
    protected = next(c["id"] for c in navigation["channels"] if c["kind"] == "text")
    retained = (
        await asyncio.to_thread(
            request,
            "POST",
            f"/api/v1/servers/{server}/channels",
            owner,
            {"name": "retained", "kind": "text"},
            expected=201,
        )
    )["id"]
    roles = await asyncio.to_thread(request, "GET", f"/api/v1/servers/{server}/roles", owner)
    role = next(r["id"] for r in roles["roles"] if r["is_default"])
    path = f"/api/v1/servers/{server}/channels/{protected}/role-overrides/{role}"
    url = "ws://gateway:8000/ws"
    async with connect(url, additional_headers={"Authorization": f"Bearer {member}"}) as first:
        assert await receive(first) == {"type": "connected"}
        async with connect(
            url, subprotocols=["discordia.auth.v1", f"discordia.jwt.{member}"]
        ) as second:
            assert await receive(second) == {"type": "connected"}
            for socket in (first, second):
                await subscribed(socket, protected)
                await subscribed(socket, retained)
            await instances_verified()
            async with connect(
                url, additional_headers={"Authorization": f"Bearer {owner}"}
            ) as writer:
                assert await receive(writer) == {"type": "connected"}
                await sent(writer, server, protected, "Visible baseline")
                await asyncio.gather(*(delivered(s, protected) for s in (first, second)))
                await verify_denial(
                    request,
                    writer,
                    (first, second),
                    owner,
                    member,
                    server,
                    protected,
                    retained,
                    path,
                )
    Path("/test-state/settings-live-evidence.json").write_text(
        json.dumps(
            {
                "instances": 2,
                "baseline_delivery": True,
                "channel_denial": True,
                "retained_channel_delivery": True,
                "login_kept": True,
                "fresh_subscription_denied": True,
                "clear_restores_access": True,
            },
            indent=2,
        )
    )
    print(
        "Two real processes: baseline, channel denial, retained socket traffic, "
        "login and clear passed"
    )


async def verify_denial(request, writer, sockets, owner, member, server, protected, retained, path):
    saved = await asyncio.to_thread(
        request, "PUT", path, owner, {"allow": [], "deny": ["view_channels"], "version": "1"}
    )
    assert saved["version"] == "2"
    fresh = await asyncio.to_thread(request, "GET", f"/api/v1/servers/{server}", member)
    assert protected not in {c["id"] for c in fresh["channels"]}
    assert retained in {c["id"] for c in fresh["channels"]}
    await sent(writer, server, protected, "Must stay hidden")
    await sent(writer, server, retained, "Login and unrelated subscription remain active")
    await asyncio.gather(*(delivered(s, retained, protected) for s in sockets))
    await asyncio.gather(*(no_denied_frames(s, protected) for s in sockets))
    for socket in sockets:
        await socket.send(json.dumps({"type": "subscribe", "channel_id": protected}))
        while True:
            frame = await receive(socket)
            if frame.get("type") == "error":
                assert frame["code"] == "forbidden"
                break
            assert frame.get("type") != "subscribed", "Denied channel re-admitted"
    await asyncio.to_thread(request, "PUT", path, owner, {"allow": [], "deny": [], "version": "2"})
    for socket in sockets:
        await subscribed(socket, protected)


if __name__ == "__main__":
    if sys.argv[1] == "configure":
        configure(sys.argv[2])
    elif sys.argv[1] == "verify":
        asyncio.run(verify())
    else:
        raise SystemExit("Unknown channel-override runtime stage")
