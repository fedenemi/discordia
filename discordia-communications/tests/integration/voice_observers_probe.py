"""Prove observer-only visibility using real Gateway, Servers and two processes.

The controller removes connect_voice before observation and later view_channels
in the disposable Servers database. Those fixtures isolate permission behavior
without inventing an unimplemented public role editor. Credentials remain in
memory; failures print stage and exception type only.
"""

import asyncio
from urllib.parse import parse_qs, urlparse
from uuid import uuid4

import httpx
from voice_flow_probe import SOCKET, STATE, api, command, create_account, receive
from websockets.asyncio.client import connect

stage = "bootstrap"


async def wait_for_file(name):
    async with asyncio.timeout(60):
        while not (STATE / name).exists():
            await asyncio.sleep(0.1)


async def exercise(client, owner, observer, outsider, server, channel, text):
    global stage
    async with (
        connect(
            SOCKET, additional_headers={"Authorization": f"Bearer {observer['access_token']}"}
        ) as watch,
        connect(
            SOCKET, additional_headers={"Authorization": f"Bearer {owner['access_token']}"}
        ) as voice,
    ):
        await receive(watch, "connected")
        await receive(voice, "connected")
        stage = "view-only observation and empty initial roster"
        await command(watch, "voice_watch", server_id=server, channel_id=channel)
        assert (await receive(watch, "voice_presence"))["participants"] == []
        stage = "remote owner joins, observer receives user IDs"
        await command(voice, "voice_join", server_id=server, channel_id=channel)
        joined = (await receive(voice, "voice_joined"))["participant"]
        event = await receive(watch, "voice_presence", lambda e: len(e["participants"]) == 1)
        assert event["participants"] == [joined]
        (STATE / "channel").write_text(channel)
        (STATE / "server").write_text(server)
        (STATE / "ready").touch()
        await wait_for_file("continue")
        stage = "connect_voice denied while observation remains active"
        await command(watch, "voice_watch", server_id=server, channel_id=channel)
        assert (await receive(watch, "voice_presence"))["participants"] == [joined]
        await command(watch, "voice_join", server_id=server, channel_id=channel)
        assert (await receive(watch, "error"))["code"] == "voice_forbidden"
        stage = "text channel and nonmember observation denied"
        await command(watch, "voice_watch", server_id=server, channel_id=text)
        assert (await receive(watch, "error"))["code"] == "voice_forbidden"
        async with connect(
            SOCKET,
            additional_headers={"Authorization": f"Bearer {outsider['access_token']}"},
        ) as stranger:
            await receive(stranger, "connected")
            await command(stranger, "voice_watch", server_id=server, channel_id=channel)
            assert (await receive(stranger, "error"))["code"] == "voice_forbidden"
        stage = "owner switches and final participant list becomes empty"
        destination = await api(
            client,
            "POST",
            f"/api/v1/servers/{server}/channels",
            {"name": "other-voice", "kind": "voice"},
            owner,
            expected=201,
        )
        await command(voice, "voice_join", server_id=server, channel_id=destination["id"])
        await receive(voice, "voice_joined")
        await receive(watch, "voice_presence", lambda e: e["participants"] == [])
        stage = "view_channels removal withdraws watch without logging out"
        (STATE / "revoke").touch()
        await wait_for_file("revoked")
        assert (await receive(watch, "voice_unwatched", timeout=30))["reason"] == "access_revoked"
        await command(watch, "voice_watch", server_id=server, channel_id=channel)
        assert (await receive(watch, "error"))["code"] == "voice_forbidden"
        stage = "logout closes an observer socket"
        await api(
            client,
            "DELETE",
            "/api/v1/users/sessions/current",
            {"refresh_token": observer["refresh_token"]},
            expected=204,
        )
        await asyncio.wait_for(watch.wait_closed(), timeout=15)


async def main():
    global stage
    async with httpx.AsyncClient(timeout=10) as client:
        owner, observer, outsider = [
            await create_account(client, name) for name in ("Ana", "Bruno", "Eva")
        ]
        stage = "create server and observer membership"
        created = await api(
            client,
            "POST",
            "/api/v1/servers",
            {"name": "Observer test", "request_id": str(uuid4())},
            owner,
            expected=201,
        )
        server = created["server"]["id"]
        voice = next(c["id"] for c in created["channels"] if c["kind"] == "voice")
        text = next(c["id"] for c in created["channels"] if c["kind"] == "text")
        invite = await api(
            client, "POST", f"/api/v1/servers/{server}/invitations", {}, owner, expected=201
        )
        token = parse_qs(urlparse(invite["invite_url"]).fragment)["token"][0]
        await api(
            client,
            "POST",
            "/api/v1/servers/invitations/redeem",
            {"token": token},
            observer,
            expected=201,
        )
        await exercise(client, owner, observer, outsider, server, voice, text)
    print(
        "Observer presence across instances, view-only access, switch and revocation/logout: passed"
    )


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except Exception as error:
        print(f"Observer probe failed at {stage}: {type(error).__name__}", flush=True)
        raise SystemExit(1) from None
