"""Verify declared silence through real Users, Gateway and two Communications processes.

Reuse the maintained isolated settings harness. Browser-style handshakes carry real
login tokens; the host checks actual process sockets before a third observer joins.
Only safe outcomes and disposable resource IDs are written as evidence, never tokens.
"""

import asyncio
import json
import os
import runpy
import sys
from pathlib import Path
from uuid import uuid4


async def receive(socket, kind, predicate=lambda _: True):
    """Bound each expected transition and fail on unexpected service errors."""
    async with asyncio.timeout(15):
        while True:
            frame = json.loads(await socket.recv())
            if frame.get("type") == "error" and kind != "error":
                raise AssertionError(f"Unexpected voice error: {frame.get('code')}")
            if frame.get("type") == kind and predicate(frame):
                return frame


async def command(socket, kind, **fields):
    request = str(uuid4())
    await socket.send(json.dumps({"type": kind, "request_id": request, **fields}))
    return request


async def roster(socket, kind, participant, muted, deafened):
    """Require both fields on the same participant, not two unrelated snapshots."""
    return await receive(
        socket,
        kind,
        lambda frame: any(
            p["participant_id"] == participant and p["muted"] is muted and p["deafened"] is deafened
            for p in frame["participants"]
        ),
    )


async def change(sender, participant, muted, deafened):
    request = await command(
        sender, "voice_set_microphone", participant_id=participant, muted=muted, deafened=deafened
    )
    ack = await receive(sender, "voice_microphone_set", lambda f: f["request_id"] == request)
    assert ack["participant"]["muted"] is muted
    assert ack["participant"]["deafened"] is deafened


async def transitions(alice, bob, observer, a, b):
    """Cover every badge transition, repeat assignments, and forged/invalid input."""
    for muted, deafened in [(True, True), (True, True), (True, False), (False, False)]:
        await change(alice, a, muted, deafened)
        await roster(bob, "voice_participants", a, muted, deafened)
        await roster(observer, "voice_presence", a, muted, deafened)
    for fields, error in [
        ({"participant_id": b, "muted": True, "deafened": True}, "voice_stale_participant"),
        ({"participant_id": a, "muted": False, "deafened": True}, "invalid_voice_command"),
        ({"participant_id": a, "muted": True, "deafened": "true"}, "invalid_voice_command"),
        (
            {"participant_id": a, "muted": True, "deafened": True, "user_id": str(uuid4())},
            "invalid_voice_command",
        ),
    ]:
        await command(alice, "voice_set_microphone", **fields)
        assert (await receive(alice, "error"))["code"] == error
    await change(alice, a, True, True)
    await command(alice, "voice_set_microphone", participant_id=a, muted=False)
    legacy = await receive(alice, "voice_microphone_set")
    assert not legacy["participant"]["muted"] and not legacy["participant"]["deafened"]


async def retirement(alice, bob, observer, a, server, channel):
    """A new participation is explicit; old IDs cannot affect it or other sockets."""
    await command(alice, "voice_leave", participant_id=a)
    await receive(alice, "voice_left")
    await receive(
        observer,
        "voice_presence",
        lambda f: all(p["participant_id"] != a for p in f["participants"]),
    )
    await command(
        alice,
        "voice_join",
        server_id=server,
        channel_id=channel,
        muted=True,
        deafened=True,
        supports_listen_only=True,
    )
    current = (await receive(alice, "voice_joined"))["participant"]
    assert current["participant_id"] != a and current["deafened"]
    await roster(bob, "voice_participants", current["participant_id"], True, True)
    await command(alice, "voice_set_microphone", participant_id=a, muted=False)
    assert (await receive(alice, "error"))["code"] == "voice_stale_participant"


async def verify():
    """Establish two actual process recipients, then test an observer without joining."""
    from websockets.asyncio.client import connect

    support = runpy.run_path("/test-support/settings-probe.py")
    request = support["request"]
    owner, member, server = await asyncio.to_thread(support["bootstrap"])
    nav = await asyncio.to_thread(request, "GET", f"/api/v1/servers/{server}", owner)
    channel = next(c["id"] for c in nav["channels"] if c["kind"] == "voice")
    url = "ws://gateway:8000/ws"
    async with connect(url, subprotocols=["discordia.auth.v1", f"discordia.jwt.{owner}"]) as alice:
        await receive(alice, "connected")
        async with connect(
            url, subprotocols=["discordia.auth.v1", f"discordia.jwt.{member}"]
        ) as bob:
            await receive(bob, "connected")
            for socket in (alice, bob):
                await command(
                    socket,
                    "voice_join",
                    server_id=server,
                    channel_id=channel,
                    supports_listen_only=True,
                )
            a = (await receive(alice, "voice_joined"))["participant"]["participant_id"]
            b = (await receive(bob, "voice_joined"))["participant"]["participant_id"]
            await receive(bob, "voice_participants", lambda f: len(f["participants"]) == 2)
            await barrier()
            await change(alice, a, True, True)
            async with connect(
                url, subprotocols=["discordia.auth.v1", f"discordia.jwt.{member}"]
            ) as observer:
                await receive(observer, "connected")
                await command(observer, "voice_watch", server_id=server, channel_id=channel)
                await roster(observer, "voice_presence", a, True, True)
                await transitions(alice, bob, observer, a, b)
                await retirement(alice, bob, observer, a, server, channel)
    evidence = {
        "instances": 2,
        "authenticated": True,
        "observer_without_join": True,
        "initial_and_late_state": True,
        "transitions_and_retries": True,
        "legacy_mute": True,
        "invalid_and_foreign_commands": True,
        "fresh_participation": True,
    }
    Path("/test-state/settings-live-evidence.json").write_text(json.dumps(evidence, indent=2))
    await browser_handoff(server, channel)


async def barrier():
    """Wait for the host to count one established Gateway socket in each process."""
    Path("/test-state/settings-subscribed").touch()
    async with asyncio.timeout(20):
        while not Path("/test-state/settings-instances-verified").exists():
            await asyncio.sleep(0.1)


async def browser_handoff(server, channel):
    """Optionally keep disposable services alive for browser acceptance from the host."""
    if os.getenv("VOICE_BROWSER_ACCEPTANCE") != "1":
        return
    Path("/test-state/voice-browser.json").write_text(
        json.dumps({"server": server, "channel": channel})
    )
    async with asyncio.timeout(600):
        while not Path("/test-state/voice-browser-complete").exists():
            await asyncio.sleep(0.5)


def configure(path):
    """Reuse isolated ports/resources; select the issue client only for browser checks."""
    support = runpy.run_path(str(Path(__file__).with_name("settings-live-probe.py")))
    support["configure"](path)
    document = json.loads(Path(path).read_text())
    communications = document["services"]["communications"]
    for mount in communications["volumes"]:
        if mount.get("target") == "/settings-live-probe.py":
            mount["source"] = str(Path(__file__).resolve())
    if os.getenv("VOICE_BROWSER_ACCEPTANCE") == "1":
        communications["environment"]["VOICE_BROWSER_ACCEPTANCE"] = "1"
        app = Path(__file__).resolve().parents[3] / "discordia-app"
        document["services"]["web"]["build"]["context"] = str(app)
        print(f"Browser fixture directory: {Path(path).parent}", flush=True)
    Path(path).write_text(json.dumps(document))


if __name__ == "__main__":
    if sys.argv[1] == "configure":
        configure(sys.argv[2])
    else:
        try:
            asyncio.run(verify())
        except Exception as error:
            print(f"Voice silence assertion failed: {type(error).__name__}", flush=True)
            raise SystemExit(1) from None
