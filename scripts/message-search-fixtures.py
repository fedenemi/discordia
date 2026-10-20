"""Create disposable client acceptance data using public Gateway operations.

Reuse Communications' integration-only HTTP/socket helpers, never service internals
or database access. Standard output is a private fixture file owned by the runner;
it contains test login inputs but no access or refresh tokens.
"""

import asyncio
import json
import sys
from urllib.parse import parse_qs, urlparse
from uuid import uuid4

import httpx

sys.path.insert(0, "/search-support")
from search_flow_probe import api, send


async def register(client, name):
    email = f"app-search-{uuid4()}@example.com"
    password = "Disposable-search-test-123"
    session = await api(client, "POST", "/api/v1/users", payload={
        "display_name": name, "email": email, "password": password,
        "refresh_token_delivery": "body",
    }, expected=201)
    return session, {"email": email, "password": password}


async def main():
    async with httpx.AsyncClient(timeout=20) as client:
        owner, owner_login = await register(client, "Search Owner")
        member, member_login = await register(client, "Search Member")
        former, former_login = await register(client, "Former Author")
        outsider, outsider_login = await register(client, "Outside Member")
        created = await api(client, "POST", "/api/v1/servers", owner, {
            "name": "Client Search Acceptance", "request_id": str(uuid4()),
        }, expected=201)
        server = created["server"]["id"]
        channel = next(c["id"] for c in created["channels"] if c["kind"] == "text")
        invitation = await api(client, "POST", f"/api/v1/servers/{server}/invitations", owner, {}, expected=201)
        token = parse_qs(urlparse(invitation["invite_url"]).fragment)["token"][0]
        memberships = []
        for account in [member, former]:
            memberships.append(await api(client, "POST", "/api/v1/servers/invitations/redeem", account, {"token": token}, expected=201))
        other = await api(client, "POST", "/api/v1/servers", owner, {
            "name": "Isolated Search Scope", "request_id": str(uuid4()),
        }, expected=201)
        hidden_channel = next(c["id"] for c in other["channels"] if c["kind"] == "text")
        await send(owner, other["server"]["id"], hidden_channel, "needle hidden server")
        for index in range(52):
            await send(owner, server, channel, f"Needle owner {index:02}")
        await send(member, server, channel, "needle from current member")
        await send(former, server, channel, "needle from former author")
        await send(owner, server, channel, "árbol literal .* [x]? &+")
        await api(client, "DELETE", f"/api/v1/servers/{server}/membership/{memberships[1]['membership_id']}", former, expected=204)
        print(json.dumps({
            "owner": owner_login, "member": member_login, "former": former_login,
            "outsider": outsider_login, "serverId": server, "channelId": channel,
            "otherServerId": other["server"]["id"], "ownerId": owner["identity"]["user_id"],
            "formerId": former["identity"]["user_id"],
        }))


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except Exception as error:
        print(f"Client fixture setup failed: {type(error).__name__}", file=sys.stderr)
        raise SystemExit(1) from None
