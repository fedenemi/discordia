"""Verify real Gateway search, server isolation and revoked visibility.

The runner owns a disposable stack. All identities come from real Users account
creation and all messages from acknowledged Gateway WebSocket commands. No
provider, session validation, permission query or persistence operation is mocked.
Failures expose fixed stage labels and statuses, never account or message bodies.
"""

import asyncio
import json
from urllib.parse import parse_qs, urlparse
from uuid import uuid4

import httpx
from websockets.asyncio.client import connect

BASE = "http://gateway:8000"
stage = "bootstrap"


async def api(client, method, path, account=None, payload=None, params=None, expected=200):
    headers = {"Authorization": f"Bearer {account['access_token']}"} if account else {}
    response = await client.request(
        method, BASE + path, headers=headers, json=payload, params=params
    )
    assert response.status_code == expected, f"{stage}: unexpected status {response.status_code}"
    return response.json() if response.content else None


async def account(client, name):
    return await api(
        client,
        "POST",
        "/api/v1/users",
        payload={
            "display_name": name,
            "email": f"search-{uuid4()}@example.com",
            "password": "Search-test-password-123",
            "refresh_token_delivery": "body",
        },
        expected=201,
    )


async def send(account, server, channel, text):
    """Wait for durable message acknowledgement, without relying on fan-out timing."""
    async with connect(
        "ws://gateway:8000/ws",
        open_timeout=5,
        additional_headers={"Authorization": f"Bearer {account['access_token']}"},
    ) as socket:
        async with asyncio.timeout(10):
            assert json.loads(await socket.recv())["type"] == "connected"
            await socket.send(
                json.dumps(
                    {
                        "type": "send_message",
                        "server_id": server,
                        "channel_id": channel,
                        "client_message_id": str(uuid4()),
                        "content": text,
                    }
                )
            )
            while True:
                event = json.loads(await socket.recv())
                assert event["type"] != "error", f"{stage}: message rejected"
                if event["type"] == "message_ack":
                    return event["message"]


async def main():
    global stage
    async with httpx.AsyncClient(timeout=20) as client:
        stage = "create real accounts and membership"
        owner, member, outsider = [
            await account(client, name) for name in ["Owner", "Member", "Other"]
        ]
        created = await api(
            client,
            "POST",
            "/api/v1/servers",
            owner,
            {"name": "Search acceptance", "request_id": str(uuid4())},
            expected=201,
        )
        server = created["server"]["id"]
        channel = next(c["id"] for c in created["channels"] if c["kind"] == "text")
        invitation = await api(
            client, "POST", f"/api/v1/servers/{server}/invitations", owner, {}, expected=201
        )
        token = parse_qs(urlparse(invitation["invite_url"]).fragment)["token"][0]
        membership = await api(
            client,
            "POST",
            "/api/v1/servers/invitations/redeem",
            member,
            {"token": token},
            expected=201,
        )
        other = await api(
            client,
            "POST",
            "/api/v1/servers",
            owner,
            {"name": "Other scope", "request_id": str(uuid4())},
            expected=201,
        )
        other_channel = next(c["id"] for c in other["channels"] if c["kind"] == "text")
        stage = "persist messages via Gateway"
        old = await send(owner, server, channel, "Hola earlier")
        newest = await send(owner, server, channel, "middle HOLA latest")
        member_message = await send(member, server, channel, "hola by member")
        await send(owner, other["server"]["id"], other_channel, "hola other server")
        path = f"/api/v1/messages/servers/{server}/search"
        stage = "public API filters and pagination"
        await api(client, "GET", path, params={"q": "hola"}, expected=401)
        await api(client, "GET", path, outsider, params={"q": "hola"}, expected=403)
        first = await api(client, "GET", path, member, params={"q": "hola", "limit": 1})
        assert first["items"][0]["id"] == member_message["id"] and first["has_more"]
        author = owner["identity"]["user_id"]
        combined = await api(
            client, "GET", path, member, params={"q": "hola", "author_id": author, "limit": 1}
        )
        assert combined["items"][0]["id"] == newest["id"] and combined["has_more"]
        second = await api(
            client,
            "GET",
            path,
            member,
            params={"q": "hola", "author_id": author, "cursor": combined["next_cursor"]},
        )
        assert [row["id"] for row in second["items"]] == [old["id"]] and not second["has_more"]
        authors = await api(client, "GET", path, member, params={"author_id": author})
        assert len(authors["items"]) == 2
        empty = {"items": [], "has_more": False, "next_cursor": None}
        assert await api(client, "GET", path, member, params={"q": "absent"}) == empty
        stage = "revoke current view permission"
        roles = await api(client, "GET", f"/api/v1/servers/{server}/roles", owner)
        default = next(role for role in roles["roles"] if role["is_default"])
        stage = "replace default-role grants"
        await api(
            client,
            "PUT",
            f"/api/v1/servers/{server}/roles/{default['id']}/permissions",
            owner,
            {"permissions": [], "version": default["version"]},
        )
        stage = "search after visibility revocation"
        await api(
            client,
            "GET",
            path,
            member,
            params={"q": "hola", "cursor": first["next_cursor"]},
            expected=403,
        )
        # The owner retains authority; another member's grant loss must not hide their data.
        stage = "owner after member visibility revocation"
        assert len((await api(client, "GET", path, owner, params={"q": "hola"}))["items"]) == 3
        stage = "leave membership and reject next search"
        await api(
            client,
            "DELETE",
            f"/api/v1/servers/{server}/membership/{membership['membership_id']}",
            member,
            expected=204,
        )
        await api(client, "GET", path, member, params={"q": "hola"}, expected=403)
        stage = "both migrated instances ready"
        for host in ["communications", "communications-replica"]:
            assert (await client.get(f"http://{host}:8000/readyz")).status_code == 200
    print("Search filters, pagination, isolation, revoked visibility and membership: passed")


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except Exception as error:
        print(f"Search probe failed at {stage}: {type(error).__name__}", flush=True)
        if isinstance(error, AssertionError) and str(error):
            print(str(error), flush=True)
        raise SystemExit(1) from None
