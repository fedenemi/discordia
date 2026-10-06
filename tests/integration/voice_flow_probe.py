"""Exercise public identity, room permission and directed signals through Gateway.

Only synthetic negotiation data is sent. This proves signaling, not audible media.
The controller confirms two broker bindings while sockets remain open. Secrets stay
in memory, and failures print a fixed stage instead of HTTP bodies or credentials.
"""

import asyncio
import json
from contextlib import AsyncExitStack
from pathlib import Path
from urllib.parse import parse_qs, urlparse
from uuid import uuid4

import httpx
from websockets.asyncio.client import connect

BASE = "http://gateway:8000"
SOCKET = "ws://gateway:8000/ws"
STATE = Path("/voice-state")
stage = "bootstrap"


async def api(client, method, path, payload, account=None, expected=200):
    headers = {"Authorization": f"Bearer {account['access_token']}"} if account else {}
    response = await client.request(method, BASE + path, json=payload, headers=headers)
    if response.status_code != expected:
        print(f"HTTP {method} returned {response.status_code} at {stage}", flush=True)
        raise AssertionError("Unexpected HTTP status")
    return response.json() if response.content else None


async def receive(socket, kind, predicate=lambda _: True, timeout=10):
    async with asyncio.timeout(timeout):
        while True:
            event = json.loads(await socket.recv())
            if event["type"] == "error" and kind != "error":
                raise AssertionError(f"{stage}: {event['code']}")
            if event["type"] == kind and predicate(event):
                return event


async def command(socket, kind, **fields):
    await socket.send(json.dumps({"type": kind, "request_id": str(uuid4()), **fields}))


async def create_account(client, name):
    return await api(
        client,
        "POST",
        "/api/v1/users",
        {
            "display_name": name,
            "email": f"voice-{uuid4()}@example.com",
            "password": "Voice-test-password-123",
            "refresh_token_delivery": "body",
        },
        expected=201,
    )


async def negotiate(alice, bob, alice_id, bob_id):
    for sender, target, sender_id, target_id, payload in [
        (alice, bob, alice_id, bob_id, {"type": "offer", "sdp": "v=0\r\n"}),
        (bob, alice, bob_id, alice_id, {"type": "answer", "sdp": "v=0\r\n"}),
        (alice, bob, alice_id, bob_id, {"type": "ice", "candidate": "candidate:test"}),
    ]:
        await command(
            sender, "voice_signal", participant_id=sender_id, target_id=target_id, signal=payload
        )
        received = await receive(target, "voice_signal")
        assert received["participant_id"] == sender_id and received["target_id"] == target_id
        assert received["signal"]["type"] == payload["type"]


async def exercise(client, alice_account, bob_account, outsider, server_id, channel_id, text_id):
    global stage
    async with (
        AsyncExitStack() as reopened,
        connect(
            SOCKET,
            subprotocols=[
                "discordia.auth.v1",
                f"discordia.jwt.{alice_account['access_token']}",
            ],
        ) as alice,
        connect(
            SOCKET,
            additional_headers={
                "Authorization": f"Bearer {bob_account['access_token']}",
            },
        ) as bob,
    ):
        await receive(alice, "connected")
        await receive(bob, "connected")
        stage = "real Servers voice admission (requires connect_voice)"
        await command(alice, "voice_join", server_id=server_id, channel_id=channel_id, muted=True)
        a = (await receive(alice, "voice_joined"))["participant"]["participant_id"]
        await command(bob, "voice_join", server_id=server_id, channel_id=channel_id)
        b = (await receive(bob, "voice_joined"))["participant"]["participant_id"]
        await receive(alice, "voice_participants", lambda e: len(e["participants"]) == 2)
        await receive(bob, "voice_participants", lambda e: len(e["participants"]) == 2)
        stage = "late join receives declared microphone state"
        await receive(
            bob,
            "voice_participants",
            lambda e: any(p["participant_id"] == a and p["muted"] for p in e["participants"]),
        )
        stage = "own microphone state and forged participant rejection"
        await command(alice, "voice_set_microphone", participant_id=b, muted=True)
        assert (await receive(alice, "error"))["code"] == "voice_stale_participant"
        for muted in [True, True, False]:
            await command(alice, "voice_set_microphone", participant_id=a, muted=muted)
            ack = await receive(alice, "voice_microphone_set")
            assert ack["participant"]["muted"] is muted
            await receive(
                bob,
                "voice_participants",
                lambda e, muted=muted: any(
                    p["participant_id"] == a and p["muted"] is muted for p in e["participants"]
                ),
            )
        stage = "reconnect creates a new participant with current microphone state"
        old_b = b
        await bob.close()
        async with connect(
            SOCKET,
            additional_headers={
                "Authorization": f"Bearer {bob_account['access_token']}",
            },
        ) as replacement:
            await receive(replacement, "connected")
            await command(
                replacement, "voice_join", server_id=server_id, channel_id=channel_id, muted=True
            )
            current = (await receive(replacement, "voice_joined"))["participant"]
            assert current["participant_id"] != old_b and current["muted"] is True
            await receive(
                alice,
                "voice_participants",
                lambda e: any(
                    p["participant_id"] == current["participant_id"] and p["muted"]
                    for p in e["participants"]
                ),
            )
            await command(replacement, "voice_set_microphone", participant_id=old_b, muted=False)
            assert (await receive(replacement, "error"))["code"] == "voice_stale_participant"
        # Continue the existing signaling/switch/logout probe with a fresh socket.
        bob = await reopened.enter_async_context(
            connect(
                SOCKET,
                additional_headers={
                    "Authorization": f"Bearer {bob_account['access_token']}",
                },
            )
        )
        await receive(bob, "connected")
        await command(bob, "voice_join", server_id=server_id, channel_id=channel_id)
        b = (await receive(bob, "voice_joined"))["participant"]["participant_id"]
        await receive(
            alice,
            "voice_participants",
            lambda e: any(p["participant_id"] == b for p in e["participants"]),
        )
        (STATE / "channel").write_text(channel_id)
        (STATE / "ready").touch()
        async with asyncio.timeout(30):
            while not (STATE / "continue").exists():
                await asyncio.sleep(0.1)
        stage = "offer, answer and ICE across instances"
        await negotiate(alice, bob, a, b)
        stage = "text channel and nonmember denial"
        await command(alice, "voice_join", server_id=server_id, channel_id=text_id)
        assert (await receive(alice, "error"))["code"] == "voice_forbidden"
        async with connect(
            SOCKET,
            additional_headers={
                "Authorization": f"Bearer {outsider['access_token']}",
            },
        ) as stranger:
            await receive(stranger, "connected")
            await command(stranger, "voice_join", server_id=server_id, channel_id=channel_id)
            assert (await receive(stranger, "error"))["code"] == "voice_forbidden"
        stage = "switch without ghost participant"
        destination = await api(
            client,
            "POST",
            f"/api/v1/servers/{server_id}/channels",
            {
                "name": "second-voice",
                "kind": "voice",
            },
            alice_account,
            expected=201,
        )
        await command(alice, "voice_join", server_id=server_id, channel_id=destination["id"])
        await receive(alice, "voice_joined")
        await receive(bob, "voice_participants", lambda e: len(e["participants"]) == 1)
        await command(
            alice,
            "voice_signal",
            participant_id=a,
            target_id=b,
            signal={"type": "offer", "sdp": "v=0"},
        )
        assert (await receive(alice, "error"))["code"] == "voice_stale_participant"
        stage = "logout withdraws established admission"
        await api(
            client,
            "DELETE",
            "/api/v1/users/sessions/current",
            {
                "refresh_token": bob_account["refresh_token"],
            },
            expected=204,
        )
        assert (await receive(bob, "voice_left", timeout=15))["reason"] == "access_revoked"
        await bob.wait_closed()


async def main():
    global stage
    async with httpx.AsyncClient(timeout=10) as client:
        alice, bob, outsider = [
            await create_account(client, name) for name in ("Ana", "Bruno", "Eva")
        ]
        stage = "server creation"
        response = await api(
            client,
            "POST",
            "/api/v1/servers",
            {
                "name": "Voice test",
                "request_id": str(uuid4()),
            },
            alice,
            expected=201,
        )
        server = response["server"]["id"]
        voice = next(c["id"] for c in response["channels"] if c["kind"] == "voice")
        text = next(c["id"] for c in response["channels"] if c["kind"] == "text")
        stage = "invitation creation"
        invitation = await api(
            client, "POST", f"/api/v1/servers/{server}/invitations", {}, alice, expected=201
        )
        token = parse_qs(urlparse(invitation["invite_url"]).fragment)["token"][0]
        stage = "invitation redemption"
        await api(
            client,
            "POST",
            "/api/v1/servers/invitations/redeem",
            {"token": token},
            bob,
            expected=201,
        )
        await exercise(client, alice, bob, outsider, server, voice, text)
    print("Voice admission, denial, directed offer/answer/ICE, switch and logout: passed")


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except Exception as error:
        print(f"Voice probe failed at {stage}: {type(error).__name__}", flush=True)
        raise SystemExit(1) from None
