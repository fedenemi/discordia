"""Exercise temporary mute enforcement through the real Discordia runtime.

The probe uses synthetic SDP only. It proves text authorization, voice room removal,
and signaling admission; it does not prove that peer-to-peer audio became inaudible.
Failures report fixed stage names and never print credentials or negotiation payloads.
"""

import asyncio
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from urllib.parse import parse_qs, urlparse
from uuid import uuid4

import httpx
from websockets.asyncio.client import connect

BASE = "http://gateway:8000"
SOCKET = "ws://gateway:8000/ws"
STATE = Path("/voice-state")
stage = "bootstrap"


async def api(client, method, path, payload=None, account=None, expected=200):
    headers = {"Authorization": f"Bearer {account['access_token']}"} if account else {}
    response = await client.request(method, BASE + path, json=payload, headers=headers)
    if response.status_code != expected:
        print(f"HTTP {method} returned {response.status_code} at {stage}", flush=True)
        raise AssertionError("Unexpected HTTP status")
    return response.json() if response.content else None


async def receive(socket, kind, predicate=lambda _: True, timeout=15):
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
            "email": f"mute-{uuid4()}@example.com",
            "password": "Mute-test-password-123",
            "refresh_token_delivery": "body",
        },
        expected=201,
    )


async def send_text(socket, server_id, channel_id, content, expected):
    client_message_id = str(uuid4())
    await socket.send(
        json.dumps(
            {
                "type": "send_message",
                "server_id": server_id,
                "channel_id": channel_id,
                "client_message_id": client_message_id,
                "content": content,
            }
        )
    )
    event = await receive(socket, expected)
    if expected == "message_ack":
        assert event["client_message_id"] == client_message_id
    return event


async def join_voice(socket, server_id, channel_id):
    await command(socket, "voice_join", server_id=server_id, channel_id=channel_id)
    return (await receive(socket, "voice_joined"))["participant"]["participant_id"]


async def signal(sender, receiver, sender_id, receiver_id):
    await command(
        sender,
        "voice_signal",
        participant_id=sender_id,
        target_id=receiver_id,
        signal={"type": "offer", "sdp": "v=0\r\n"},
    )
    delivered = await receive(receiver, "voice_signal")
    assert delivered["participant_id"] == sender_id
    assert delivered["target_id"] == receiver_id


async def apply_mute(client, owner, server_id, membership_id, expires_at):
    return await api(
        client,
        "POST",
        f"/api/v1/servers/{server_id}/members/{membership_id}/mutes",
        {
            "request_id": str(uuid4()),
            "expires_at": expires_at.isoformat(),
            "reason": "Integration mute enforcement",
        },
        owner,
        expected=201,
    )


async def revoke_mute(client, owner, server_id, membership_id, mute_id):
    await api(
        client,
        "DELETE",
        f"/api/v1/servers/{server_id}/members/{membership_id}/mutes/{mute_id}",
        account=owner,
        expected=204,
    )


async def exercise(client, owner, member, server_id, membership_id, voice_id, text_id):
    global stage
    async with (
        connect(
            SOCKET,
            subprotocols=["discordia.auth.v1", f"discordia.jwt.{owner['access_token']}"],
        ) as owner_socket,
        connect(
            SOCKET,
            additional_headers={"Authorization": f"Bearer {member['access_token']}"},
        ) as member_socket,
    ):
        await receive(owner_socket, "connected")
        await receive(member_socket, "connected")
        stage = "baseline text and voice admission"
        owner_participant = await join_voice(owner_socket, server_id, voice_id)
        member_participant = await join_voice(member_socket, server_id, voice_id)
        await receive(
            owner_socket, "voice_participants", lambda event: len(event["participants"]) == 2
        )
        await receive(
            member_socket, "voice_participants", lambda event: len(event["participants"]) == 2
        )
        await send_text(member_socket, server_id, text_id, "Before mute", "message_ack")
        (STATE / "channel").write_text(voice_id)
        (STATE / "ready").touch()
        async with asyncio.timeout(30):
            while not (STATE / "continue").exists():
                await asyncio.sleep(0.1)

        stage = "mute invalidates active voice and current text sends"
        mute = await apply_mute(
            client,
            owner,
            server_id,
            membership_id,
            datetime.now(UTC) + timedelta(minutes=5),
        )
        left = await receive(member_socket, "voice_left", timeout=20)
        assert left["participant_id"] == member_participant
        assert left["reason"] == "access_revoked"
        denied = await send_text(member_socket, server_id, text_id, "During mute", "error")
        assert denied["code"] == "forbidden"
        await command(member_socket, "voice_join", server_id=server_id, channel_id=voice_id)
        assert (await receive(member_socket, "error"))["code"] == "voice_forbidden"
        await send_text(owner_socket, server_id, text_id, "Unaffected member", "message_ack")

        stage = "manual revoke restores next text and voice commands"
        await revoke_mute(client, owner, server_id, membership_id, mute["id"])
        await send_text(member_socket, server_id, text_id, "After revoke", "message_ack")
        member_participant = await join_voice(member_socket, server_id, voice_id)
        await receive(
            owner_socket, "voice_participants", lambda event: len(event["participants"]) == 2
        )
        await receive(
            member_socket,
            "voice_participants",
            lambda event: len(event["participants"]) == 2,
        )
        await signal(member_socket, owner_socket, member_participant, owner_participant)

        stage = "database-time expiry restores access without an expiry event"
        short_mute = await apply_mute(
            client,
            owner,
            server_id,
            membership_id,
            datetime.now(UTC) + timedelta(seconds=4),
        )
        left = await receive(member_socket, "voice_left", timeout=20)
        assert left["participant_id"] == member_participant
        assert left["reason"] == "access_revoked"
        await asyncio.sleep(5)
        await send_text(member_socket, server_id, text_id, "After expiry", "message_ack")
        await join_voice(member_socket, server_id, voice_id)
        assert short_mute["revoked_at"] is None


async def main():
    global stage
    async with httpx.AsyncClient(timeout=10) as client:
        owner, member = [await create_account(client, name) for name in ("Owner", "Member")]
        stage = "server creation"
        created = await api(
            client,
            "POST",
            "/api/v1/servers",
            {"name": "Mute flow", "request_id": str(uuid4())},
            owner,
            expected=201,
        )
        server_id = created["server"]["id"]
        voice_id = next(
            channel["id"] for channel in created["channels"] if channel["kind"] == "voice"
        )
        text_id = next(
            channel["id"] for channel in created["channels"] if channel["kind"] == "text"
        )
        stage = "member invitation"
        invitation = await api(
            client,
            "POST",
            f"/api/v1/servers/{server_id}/invitations",
            {},
            owner,
            expected=201,
        )
        token = parse_qs(urlparse(invitation["invite_url"]).fragment)["token"][0]
        joined = await api(
            client,
            "POST",
            "/api/v1/servers/invitations/redeem",
            {"token": token},
            member,
            expected=201,
        )
        await exercise(
            client,
            owner,
            member,
            server_id,
            joined["membership_id"],
            voice_id,
            text_id,
        )
    print(
        "Mute text denial, selective voice removal, manual revoke and database-time expiry: passed"
    )


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except Exception as error:
        print(f"Mute flow failed at {stage}: {type(error).__name__}", flush=True)
        raise SystemExit(1) from None
