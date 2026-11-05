"""Verify server metrics through real Gateway and owner services in a disposable stack.

Run inside Users: only staff fixture promotion uses its local owning repository.
All Servers/Communications facts and permissions use public Gateway contracts.
Tokens, invitation links, headers and upstream bodies never enter test output.
"""

import asyncio
import json
from datetime import datetime, timedelta, timezone
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlsplit
from urllib.request import Request, urlopen
from uuid import UUID, uuid4

import websockets
from sqlalchemy import update

from app.core.config import Settings
from app.db.session import create_database_engine, create_session_factory
from app.modules.identity.models import User

PASSWORD = "Server metrics test password 123"


def headers(account):
    return {"Authorization": "Bearer " + account["access_token"]} if account else {}


def request(method, path, account=None, expected=200, body=None, extra=None):
    """Assert only safe status/path metadata, retaining all fixture credentials in memory."""
    supplied = {**headers(account), **(extra or {})}
    data = json.dumps(body).encode() if body is not None else None
    if data is not None:
        supplied["Content-Type"] = "application/json"
    message = Request("http://gateway:8000" + path, data=data, headers=supplied, method=method)
    try:
        response = urlopen(message, timeout=10)
    except HTTPError as error:
        response = error
    with response:
        assert response.status == expected, f"{method} {path}: {response.status}, expected {expected}"
        if urlsplit(path).path.endswith(("/metrics", "/activity")):
            assert response.headers.get("Cache-Control") == "no-store"
        raw = response.read()
        return json.loads(raw) if raw else None


def register(name):
    return request("POST", "/api/v1/users", expected=201, body={
        "email": name + "-server-metrics@example.com", "password": PASSWORD,
        "display_name": name.title(), "refresh_token_delivery": "body",
    })


def create_server(owner, name):
    return request("POST", "/api/v1/servers", owner, 201,
                   {"name": name, "request_id": str(uuid4())})


def join(owner, account, server_id):
    created = request("POST", f"/api/v1/servers/{server_id}/invitations", owner, 201, {})
    token = parse_qs(urlsplit(created["invite_url"]).fragment)["token"][0]
    return request("POST", "/api/v1/servers/invitations/redeem", account, 201, {"token": token})


def role(owner, account, membership, server_id, permissions):
    prefix = f"/api/v1/servers/{server_id}"
    created = request("POST", prefix + "/roles", owner, 201, {"name": "Metrics " + permissions[0]})
    saved = request("PUT", prefix + f"/roles/{created['id']}/permissions", owner,
                    body={"permissions": permissions, "version": created["version"]})
    request("PUT", prefix + f"/members/{membership}/roles/{created['id']}", owner)
    return saved


def metric_paths(server_id):
    return [f"/api/v1/servers/{server_id}/metrics",
            f"/api/v1/messages/servers/{server_id}/metrics"]


def assert_totals(owner, server_id, new, active, messages, members=4):
    joins, activity = [request("GET", path, owner) for path in metric_paths(server_id)]
    assert joins["new_members"]["count"] == new
    assert joins["total_members"]["count"] == members
    assert joins["total_members"]["daily"][-1]["count"] == members
    assert activity["active_members"]["count"] == active
    assert activity["messages_sent"]["count"] == messages
    for result in [joins, activity]:
        assert result["server_id"] == server_id
        for key in ["new_members", "total_members", "active_members", "messages_sent"]:
            if key in result:
                assert len(result[key]["daily"]) == 7
                assert result[key]["complete"] is False


def authority(owner, member, staff, limited, server_id):
    forged = {"X-Discordia-Is-Staff": "true", "X-Discordia-User-Id": owner["identity"]["user_id"]}
    for path in metric_paths(server_id):
        request("GET", path, expected=401, extra=forged)
        request("GET", path, member, 403, extra=forged)
        request("GET", path, limited, 403)
        request("GET", path, staff, 404)
        today = datetime.now(timezone.utc).date()
        for start, end in [(today, today - timedelta(days=1)), (today, today + timedelta(days=1)),
                           (today - timedelta(days=90), today)]:
            request("GET", path + f"?start_date={start}&end_date={end}", owner, 422)
        past = request("GET", path + "?start_date=2020-01-01&end_date=2020-01-02", owner)
        key = "new_members" if "new_members" in past else "messages_sent"
        assert past[key]["count"] is None
        assert all(day["count"] is None for day in past[key]["daily"])
        if "total_members" in past:
            assert past["total_members"]["count"] is None
            assert all(day["count"] is None for day in past["total_members"]["daily"])


async def receive(socket, kind):
    async with asyncio.timeout(10):
        while True:
            frame = json.loads(await socket.recv())
            assert frame["type"] != "error", "Realtime operation rejected"
            if frame["type"] == kind:
                return frame


async def send_messages(account, community, count=2):
    channel = next(c for c in community["channels"] if c["kind"] == "text")
    for _ in range(count):
        # Fresh handshakes exercise both round-robin Communications processes.
        async with websockets.connect("ws://gateway:8000/ws", additional_headers=headers(account)) as socket:
            await receive(socket, "connected")
            command = {"type": "send_message", "server_id": community["server"]["id"],
                       "channel_id": channel["id"], "client_message_id": str(uuid4()),
                       "content": "Server metrics acceptance"}
            await socket.send(json.dumps(command))
            first = await receive(socket, "message_ack")
            await socket.send(json.dumps(command))
            again = await receive(socket, "message_ack")
            assert first["message"]["id"] == again["message"]["id"]


async def participation(owner, member, admin, community):
    sid = community["server"]["id"]
    async with websockets.connect("ws://gateway:8000/ws", additional_headers=headers(member)) as socket:
        await receive(socket, "connected")
        assert_totals(owner, sid, 4, 0, 0)
    for _ in range(3):
        request("POST", f"/api/v1/messages/servers/{sid}/activity", owner, 204)
    await send_messages(member, community)
    voice = next(c for c in community["channels"] if c["kind"] == "voice")
    async with websockets.connect("ws://gateway:8000/ws", additional_headers=headers(admin)) as socket:
        await receive(socket, "connected")
        await socket.send(json.dumps({"type": "voice_join", "request_id": str(uuid4()),
                                     "server_id": sid, "channel_id": voice["id"]}))
        await receive(socket, "voice_joined")
    assert_totals(owner, sid, 4, 3, 2)


def rejoin_and_retention(owner, member, membership, community):
    sid = community["server"]["id"]
    request("DELETE", f"/api/v1/servers/{sid}/membership/{membership}", member, 204)
    request("DELETE", f"/api/v1/servers/{sid}/membership/{membership}", member, 204)
    assert_totals(owner, sid, 4, 3, 2, members=3)
    joined = join(owner, member, sid)
    assert joined["membership_id"] != membership
    assert_totals(owner, sid, 4, 3, 2)
    channel = next(c for c in community["channels"] if c["kind"] == "text")
    request("DELETE", f"/api/v1/servers/{sid}/channels/{channel['id']}", owner,
            body={"confirm_channel_name": channel["name"]})
    assert_totals(owner, sid, 4, 3, 2)
    body = {"user_id": member["identity"]["user_id"], "request_id": str(uuid4())}
    for status in (201, 200):
        request("POST", f"/api/v1/servers/{sid}/bans", owner, status, body)
    assert_totals(owner, sid, 4, 3, 2, members=3)


def revoked_session():
    """A valid signed JWT must stop granting metrics once its Users session is revoked."""
    account = register("revoked")
    server = create_server(account, "Revoked session metric fixture")
    for path in metric_paths(server["server"]["id"]):
        request("GET", path, account)
    request("DELETE", "/api/v1/users/sessions/current", expected=204,
            body={"refresh_token": account["refresh_token"]})
    for path in metric_paths(server["server"]["id"]):
        request("GET", path, account, 401)


async def main():
    accounts = {name: register(name) for name in ["owner", "member", "admin", "limited", "staff"]}
    engine = create_database_engine(Settings())
    try:
        async with create_session_factory(engine).begin() as session:
            await session.execute(update(User).where(User.id == UUID(accounts["staff"]["identity"]["user_id"])).values(is_staff=True))
    finally:
        await engine.dispose()
    owner, member, admin, limited, staff = [accounts[name] for name in ["owner", "member", "admin", "limited", "staff"]]
    community = create_server(owner, "DIS-87 acceptance community")
    sid = community["server"]["id"]
    memberships = {name: join(owner, accounts[name], sid)["membership_id"] for name in ["member", "admin", "limited"]}
    admin_role = role(owner, admin, memberships["admin"], sid, ["administrator"])
    role(owner, limited, memberships["limited"], sid, ["manage_roles"])
    authority(owner, member, staff, limited, sid)
    assert request("GET", f"/api/v1/servers/{sid}", admin)["can_view_metrics"] is True
    await participation(owner, member, admin, community)
    rejoin_and_retention(owner, member, memberships["member"], community)
    request("PUT", f"/api/v1/servers/{sid}/roles/{admin_role['id']}/permissions", owner,
            body={"permissions": [], "version": admin_role["version"]})
    for path in metric_paths(sid):
        request("GET", path, admin, 403)
    request("POST", f"/api/v1/servers/{sid}/suspension", staff,
            body={"reason": "Disposable metrics access check"})
    for path in metric_paths(sid):
        request("GET", path, owner, 404)
    request("DELETE", f"/api/v1/servers/{sid}/suspension", staff)
    request("DELETE", f"/api/v1/servers/{sid}", staff, 202,
            {"confirm_server_name": community["server"]["name"]})
    for path in metric_paths(sid):
        request("GET", path, owner, 404)
    revoked_session()
    review = create_server(owner, "Metrics review community")
    join(owner, member, review["server"]["id"])
    await send_messages(member, review)
    print("Server metrics Gateway acceptance passed: exact totals, authority, activity, rejoin and retention.")


if __name__ == "__main__":
    asyncio.run(main())
