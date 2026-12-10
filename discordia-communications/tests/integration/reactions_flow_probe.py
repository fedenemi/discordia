"""Prove reactions through real Gateway sessions, Servers policy and two processes.

Only safe stage labels and a channel UUID enter the controller directory. Account
credentials stay in memory. The runner inspects broker bindings before allowing
mutation, proving that the sockets have subscribers on distinct processes.
"""

import asyncio
import json
from pathlib import Path
from uuid import uuid4

import httpx
from search_flow_probe import account, api, send
from websockets.asyncio.client import connect

stage = "accounts"


async def receive(socket, kind):
    async with asyncio.timeout(10):
        while True:
            event = json.loads(await socket.recv())
            if event["type"] == kind:
                return event
            assert event["type"] != "error", f"{stage}: rejected operation"


async def subscribe(socket, channel, after=None):
    await receive(socket, "connected")
    await socket.send(
        json.dumps(
            {"type": "subscribe", "channel_id": channel, **({"after": after} if after else {})}
        )
    )
    await receive(socket, "subscribed")


def ws(account):
    return connect(
        "ws://gateway:8000/ws",
        open_timeout=5,
        additional_headers={"Authorization": f"Bearer {account['access_token']}"},
    )


async def main():
    global stage
    async with httpx.AsyncClient(timeout=20) as client:
        owner, member, outsider = [
            await account(client, name) for name in ["Owner", "Member", "Other"]
        ]
        created = await api(
            client,
            "POST",
            "/api/v1/servers",
            owner,
            {"name": "Reaction acceptance", "request_id": str(uuid4())},
            expected=201,
        )
        server = created["server"]["id"]
        channel = next(c["id"] for c in created["channels"] if c["kind"] == "text")
        invite = await api(
            client, "POST", f"/api/v1/servers/{server}/invitations", owner, {}, expected=201
        )
        from urllib.parse import parse_qs, urlparse

        await api(
            client,
            "POST",
            "/api/v1/servers/invitations/redeem",
            member,
            {"token": parse_qs(urlparse(invite["invite_url"]).fragment)["token"][0]},
            expected=201,
        )
        roles = await api(client, "GET", f"/api/v1/servers/{server}/roles", owner)
        role = next(r for r in roles["roles"] if r["is_default"])
        permissions_path = f"/api/v1/servers/{server}/roles/{role['id']}/permissions"
        await api(
            client,
            "PUT",
            permissions_path,
            owner,
            {
                "permissions": ["view_channels", "send_messages", "add_reactions"],
                "version": role["version"],
            },
        )
        message = await send(owner, server, channel, "Reaction target")
        history = f"/api/v1/messages/channels/{channel}"
        await api(client, "GET", history, expected=401)
        await api(client, "GET", history, outsider, expected=403)
        async with ws(owner) as first, ws(member) as second:
            await subscribe(first, channel)
            await subscribe(second, channel)
            stage = "cross-instance bindings"
            Path("/probe-state/channel").write_text(channel)
            async with asyncio.timeout(30):
                while not Path("/probe-state/bindings-ready").exists():
                    await asyncio.sleep(0.1)
            stage = "add and idempotent replay"
            command = {
                "type": "add_reaction",
                "request_id": str(uuid4()),
                "channel_id": channel,
                "message_id": message["id"],
                "emoji": {"kind": "unicode", "value": "👍"},
            }
            for _ in range(2):
                await second.send(json.dumps(command))
                ack = await receive(second, "message_reaction_ack")
                assert ack["request_id"] == command["request_id"] and ack["count"] == 1
                assert ack["reactions_revision"] == 1
                for socket in (first, second):
                    event = await receive(socket, "message_reaction_updated")
                    assert event["count"] == 1 and "reacted_by_me" not in event
            stage = "other actor"
            await first.send(json.dumps({**command, "request_id": str(uuid4())}))
            assert (await receive(first, "message_reaction_ack"))["count"] == 2
            for socket in (first, second):
                assert (await receive(socket, "message_reaction_updated"))["count"] == 2
            stage = "remove after losing add permission"
            roles = await api(client, "GET", f"/api/v1/servers/{server}/roles", owner)
            role = next(r for r in roles["roles"] if r["is_default"])
            await api(
                client,
                "PUT",
                permissions_path,
                owner,
                {"permissions": ["view_channels", "send_messages"], "version": role["version"]},
            )
            await second.send(
                json.dumps({**command, "type": "remove_reaction", "request_id": str(uuid4())})
            )
            assert not (await receive(second, "message_reaction_ack"))["reacted_by_user"]
            for socket in (first, second):
                assert (await receive(socket, "message_reaction_updated"))["count"] == 1
            await second.send(json.dumps(command))
            assert (await receive(second, "error"))["code"] == "forbidden"
            stage = "personalized history and reconnect"
            for actor, mine in ((owner, True), (member, False)):
                page = await api(client, "GET", history, actor)
                item = page["items"][0]
                assert item["revision"] == 0 and item["reactions_revision"] == 3
                assert item["reactions"][0]["count"] == 1
                assert item["reactions"][0]["reacted_by_me"] is mine
            async with ws(member) as recovered:
                await subscribe(recovered, channel, message["sequence"])
                assert (await api(client, "GET", history, member))["items"][0]["reactions"][0][
                    "count"
                ] == 1
            stage = "message deletion"
            await first.send(
                json.dumps(
                    {"type": "delete_message", "channel_id": channel, "message_id": message["id"]}
                )
            )
            await receive(first, "message_delete_ack")
            await receive(first, "message_deleted")
            await receive(second, "message_deleted")
            assert not (await api(client, "GET", history, owner))["items"]
            await first.send(json.dumps(command))
            assert (await receive(first, "error"))["code"] == "not_found"
        for host in ("communications", "communications-replica"):
            assert (await client.get(f"http://{host}:8000/readyz")).status_code == 200
    print(
        "Reactions: cross-instance delivery, replay, policy, history, reconnect and deletion passed"
    )


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except Exception as error:
        print(f"Reaction probe failed at {stage}: {type(error).__name__}", flush=True)
        raise SystemExit(1) from None
