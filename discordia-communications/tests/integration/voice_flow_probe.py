"""Exercise trusted identity, suspension, and directed signals in a disposable stack.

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
REPLICA_SOCKET = "ws://communications-replica:8000/ws"
STATE = Path("/voice-state")
stage = "bootstrap"


async def api(client, method, path, payload, account=None, expected=200):
    headers = {}
    if account:
        headers["X-Discordia-User-Id"] = account["user_id"]
        if account.get("is_staff") is not None:
            headers["X-Discordia-Is-Staff"] = str(account["is_staff"]).lower()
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


async def await_reactivated_text(socket, channel_id):
    """Retry admission until this instance consumes the durable reactivation event."""
    async with asyncio.timeout(15):
        while True:
            await command(socket, "subscribe", channel_id=channel_id)
            event = json.loads(await socket.recv())
            if event["type"] == "subscribed" and event["channel_id"] == channel_id:
                return
            assert event["type"] == "error"
            assert event["code"] in {"forbidden", "server_suspended"}
            await asyncio.sleep(0.1)


async def await_reactivated_voice(socket, server_id, channel_id):
    """Retry voice admission until this instance observes current Servers access."""
    async with asyncio.timeout(15):
        while True:
            await command(socket, "voice_join", server_id=server_id, channel_id=channel_id)
            event = json.loads(await socket.recv())
            if event["type"] == "voice_joined":
                return event
            assert event["type"] == "error" and event["code"] == "voice_forbidden"
            await asyncio.sleep(0.1)


def identity(*, is_staff=False):
    """Create a test identity forwarded by the current trusted-ingress contract.

    Gateway's production identity injection is not implemented in this repository
    snapshot. The probe therefore provides the same forwarded fields only inside the
    isolated Compose network; Servers still authorizes the staff command from its
    canonical staff flag and Communications receives only the user/session UUIDs.
    """
    return {"user_id": str(uuid4()), "session_id": str(uuid4()), "is_staff": is_staff}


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


async def exercise(
    client,
    alice_account,
    bob_account,
    staff_account,
    outsider,
    server_id,
    channel_id,
    text_id,
):
    global stage
    async with (
        AsyncExitStack() as reopened,
        connect(
            SOCKET,
            additional_headers={
                "X-Discordia-User-Id": alice_account["user_id"],
                "X-Discordia-Session-Id": alice_account["session_id"],
            },
        ) as alice,
        connect(
            REPLICA_SOCKET,
            additional_headers={
                "X-Discordia-User-Id": bob_account["user_id"],
                "X-Discordia-Session-Id": bob_account["session_id"],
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

        stage = "text subscription and durable message"
        await command(bob, "subscribe", channel_id=text_id)
        await receive(bob, "subscribed", lambda e: e["channel_id"] == text_id)
        client_message_id = str(uuid4())
        await alice.send(
            json.dumps(
                {
                    "type": "send_message",
                    "server_id": server_id,
                    "channel_id": text_id,
                    "client_message_id": client_message_id,
                    "content": "Retained during suspension",
                }
            )
        )
        await receive(alice, "message_ack", lambda e: e["client_message_id"] == client_message_id)
        persisted_message = await receive(bob, "message_created")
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
                "X-Discordia-User-Id": outsider["user_id"],
                "X-Discordia-Session-Id": outsider["session_id"],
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
        stage = "staff suspension evicts active text and voice admission"
        await api(
            client,
            "POST",
            f"/api/v1/servers/{server_id}/suspension",
            {"reason": "integration test"},
            staff_account,
        )
        assert (await receive(alice, "voice_left", timeout=15))["reason"] == "server_suspended"
        assert (await receive(bob, "voice_left", timeout=15))["reason"] == "server_suspended"
        suspended_error = await receive(bob, "error", lambda e: e["code"] == "server_suspended")
        assert suspended_error["channel_id"] == text_id
        await asyncio.gather(alice.wait_closed(), bob.wait_closed())
        assert alice.close_code == bob.close_code == 1008

        stage = "reconnection remains denied while suspended"
        async with (
            connect(
                SOCKET,
                additional_headers={
                    "X-Discordia-User-Id": alice_account["user_id"],
                    "X-Discordia-Session-Id": alice_account["session_id"],
                },
            ) as denied_alice,
            connect(
                REPLICA_SOCKET,
                additional_headers={
                    "X-Discordia-User-Id": bob_account["user_id"],
                    "X-Discordia-Session-Id": bob_account["session_id"],
                },
            ) as denied_bob,
        ):
            await receive(denied_alice, "connected")
            await receive(denied_bob, "connected")
            await command(
                denied_alice,
                "voice_join",
                server_id=server_id,
                channel_id=channel_id,
            )
            assert (await receive(denied_alice, "error"))["code"] == "voice_forbidden"
            await command(denied_bob, "subscribe", channel_id=text_id)
            assert (await receive(denied_bob, "error"))["code"] == "forbidden"
            rejected_message_id = str(uuid4())
            await denied_alice.send(
                json.dumps(
                    {
                        "type": "send_message",
                        "server_id": server_id,
                        "channel_id": text_id,
                        "client_message_id": rejected_message_id,
                        "content": "Must not survive suspension",
                    }
                )
            )
            assert (await receive(denied_alice, "error"))["code"] in {
                "forbidden",
                "server_suspended",
            }
        await api(
            client,
            "GET",
            f"/api/v1/messages/channels/{text_id}",
            None,
            account=bob_account,
            expected=403,
        )
        stage = "staff reactivation restores current admission and history"
        await api(
            client,
            "DELETE",
            f"/api/v1/servers/{server_id}/suspension",
            None,
            account=staff_account,
        )
        async with (
            connect(
                SOCKET,
                additional_headers={
                    "X-Discordia-User-Id": alice_account["user_id"],
                    "X-Discordia-Session-Id": alice_account["session_id"],
                },
            ) as reactivated_alice,
            connect(
                REPLICA_SOCKET,
                additional_headers={
                    "X-Discordia-User-Id": bob_account["user_id"],
                    "X-Discordia-Session-Id": bob_account["session_id"],
                },
            ) as reactivated_bob,
        ):
            await receive(reactivated_alice, "connected")
            await receive(reactivated_bob, "connected")
            await await_reactivated_text(reactivated_bob, text_id)
            history = await api(
                client,
                "GET",
                f"/api/v1/messages/channels/{text_id}",
                None,
                account=bob_account,
            )
            assert any(
                item["id"] == persisted_message["message"]["id"] for item in history["items"]
            )
            assert all(
                item.get("client_message_id") != rejected_message_id for item in history["items"]
            )
            await await_reactivated_voice(reactivated_alice, server_id, channel_id)
            await await_reactivated_voice(reactivated_bob, server_id, channel_id)


async def main():
    global stage
    async with httpx.AsyncClient(timeout=10) as client:
        alice, bob, outsider = identity(), identity(), identity()
        staff = identity(is_staff=True)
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
        await exercise(client, alice, bob, staff, outsider, server, voice, text)
    print("Voice and suspension admission, eviction, reactivation, and retained history: passed")


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except Exception as error:
        print(f"Voice probe failed at {stage}: {type(error).__name__}", flush=True)
        raise SystemExit(1) from None
