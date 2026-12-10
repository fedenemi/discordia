"""Exercise DIS-88 through real Gateway routes; run only inside its Users fixture.

Only Users bootstrap data is accessed locally. Servers and Communications remain
behind their public contracts. Test bearer credentials stay in process memory and
assertions never print upstream bodies or signed URLs.
"""

import asyncio
import json
import os
import re
from datetime import datetime, timedelta, timezone
from urllib.parse import urlsplit
from uuid import UUID, uuid4

import httpx
import websockets
from app.core.config import Settings
from app.db.session import create_database_engine, create_session_factory
from app.modules.identity.metrics.models import UserActivityDay
from app.modules.identity.models import User
from sqlalchemy import func, select, update

PASSWORD = "Metrics test password 123"
PATHS = [
    "/api/v1/users/admin/metrics",
    "/api/v1/servers/admin/metrics",
    "/api/v1/messages/admin/metrics",
]


def headers(account):
    return {"Authorization": "Bearer " + account["access_token"]}


async def request(client, method, path, expected=200, account=None, **kwargs):
    supplied = kwargs.pop("headers", {})
    response = await client.request(
        method,
        path,
        headers={**(headers(account) if account else {}), **supplied},
        **kwargs,
    )
    assert response.status_code == expected, (
        f"{method} status {response.status_code}, expected {expected}"
    )
    return response


async def login(client, email):
    response = await request(
        client,
        "POST",
        "/api/v1/users/sessions",
        201,
        json={"email": email, "password": PASSWORD, "refresh_token_delivery": "body"},
    )
    return response.json()


async def register(client, email):
    response = await request(
        client,
        "POST",
        "/api/v1/users",
        201,
        json={
            "email": email,
            "password": PASSWORD,
            "display_name": "Metrics fixture",
            "refresh_token_delivery": "body",
        },
    )
    return response.json()


async def set_staff(factory, user_id, value):
    async with factory.begin() as session:
        await session.execute(
            update(User).where(User.id == UUID(user_id)).values(is_staff=value)
        )


async def setup(client, factory):
    accounts = [
        await register(client, name + "-metrics@example.com")
        for name in ["staff", "member", "target", "reader"]
    ]
    for index in [0, 2]:
        await set_staff(factory, accounts[index]["identity"]["user_id"], True)
        accounts[index] = await login(
            client,
            ["staff", "member", "target", "reader"][index] + "-metrics@example.com",
        )
    return accounts


async def assert_counts(client, staff, expected):
    for path, count in zip(PATHS, expected, strict=True):
        response = await request(client, "GET", path, account=staff)
        assert response.headers.get("cache-control") == "no-store"
        body = response.json()
        assert body["count"] == count, f"Incorrect {path} count"
        assert body["complete"] == (path == PATHS[1])
        assert (
            body["coverage_started_at"] is None
            if path == PATHS[1]
            else body["coverage_started_at"] is not None
        )


async def authority_and_ranges(client, staff, member, factory):
    forged = {
        "X-Discordia-Is-Staff": "true",
        "X-Discordia-User-Id": staff["identity"]["user_id"],
    }
    for path in [*PATHS, PATHS[0] + "/datadog-embed"]:
        await request(client, "GET", path, 401, headers=forged)
        await request(client, "GET", path, 403, account=member, headers=forged)
    for owner, path in zip(["users", "servers", "communications"], PATHS, strict=True):
        async with httpx.AsyncClient(base_url=f"http://{owner}:8000") as direct:
            await request(direct, "GET", path, 401, headers=forged)
    today = datetime.now(timezone.utc).date()
    for path in PATHS:
        for start, end in [
            (today, today - timedelta(days=1)),
            (today, today + timedelta(days=1)),
            (today - timedelta(days=90), today),
        ]:
            await request(
                client,
                "GET",
                path,
                422,
                account=staff,
                params={"start_date": str(start), "end_date": str(end)},
            )
    embed = await request(client, "GET", PATHS[0] + "/datadog-embed", account=staff)
    assert embed.json()["enabled"] == (os.getenv("METRICS_TEST_DATADOG_LOCAL") == "1")
    await set_staff(factory, staff["identity"]["user_id"], False)
    for path in PATHS:
        await request(client, "GET", path, 403, account=staff)
    await set_staff(factory, staff["identity"]["user_id"], True)


async def receive_type(socket, kind):
    async with asyncio.timeout(10):
        while True:
            message = json.loads(await socket.recv())
            if message["type"] == "error":
                raise AssertionError("Realtime command rejected")
            if message["type"] == kind:
                return message


async def verify_handshake_activity(reader, factory):
    """Accept a real handshake without duplicating registration's activity day.

    The owner integration suite also verifies validation creates an absent day.
    This fixture signs in today, so its activity must already exist before opening
    the socket, and a second accepted validation must retain exactly one row.
    """
    identity = UUID(reader["identity"]["user_id"])
    statement = (
        select(func.count())
        .select_from(UserActivityDay)
        .where(UserActivityDay.user_id == identity)
    )
    async with factory() as session:
        assert await session.scalar(statement) == 1
    async with websockets.connect(
        "ws://gateway:8000/ws", additional_headers=headers(reader)
    ) as socket:
        await receive_type(socket, "connected")
    async with factory() as session:
        assert await session.scalar(statement) == 1


async def create_messages(client, member):
    communities = []
    for name in ["Metrics first server", "Metrics second server"]:
        response = await request(
            client,
            "POST",
            "/api/v1/servers",
            201,
            account=member,
            json={"name": name, "request_id": str(uuid4())},
        )
        body = response.json()
        communities.append(
            (
                body["server"],
                next(
                    channel for channel in body["channels"] if channel["kind"] == "text"
                ),
            )
        )
    async with websockets.connect(
        "ws://gateway:8000/ws", additional_headers=headers(member)
    ) as socket:
        await receive_type(socket, "connected")
        for server, channel in communities:
            await socket.send(
                json.dumps({"type": "subscribe", "channel_id": channel["id"]})
            )
            await receive_type(socket, "subscribed")
            command = {
                "type": "send_message",
                "server_id": server["id"],
                "channel_id": channel["id"],
                "client_message_id": str(uuid4()),
                "content": "Metrics test message",
            }
            await socket.send(json.dumps(command))
            original = await receive_type(socket, "message_ack")
            await socket.send(json.dumps(command))
            replay = await receive_type(socket, "message_ack")
            assert original["message"]["id"] == replay["message"]["id"]
    return communities


async def lifecycle(client, staff, target):
    target_id = target["identity"]["user_id"]
    await request(
        client,
        "DELETE",
        "/api/v1/users/sessions/current",
        204,
        json={"refresh_token": target["refresh_token"]},
    )
    for path in PATHS:
        await request(client, "GET", path, 401, account=target)
    target = await login(client, "target-metrics@example.com")
    await request(
        client,
        "POST",
        f"/api/v1/users/admin/{target_id}/suspensions",
        204,
        account=staff,
    )
    for path in PATHS:
        await request(client, "GET", path, 401, account=target)


async def main():
    settings = Settings()
    assert settings.database.name.startswith(
        "discordia_metrics_users_"
    ) and settings.database.name.endswith("_test")
    engine = create_database_engine(settings)
    factory = create_session_factory(engine)
    try:
        async with httpx.AsyncClient(
            base_url="http://gateway:8000", timeout=10
        ) as client:
            staff, member, target, reader = await setup(client, factory)
            await verify_handshake_activity(reader, factory)
            await authority_and_ranges(client, staff, member, factory)
            await assert_counts(client, staff, [4, 0, 0])
            communities = await create_messages(client, member)
            await assert_counts(client, staff, [4, 2, 2])
            if os.getenv("METRICS_TEST_DATADOG_LOCAL") == "1":
                await verify_local_graphs(client, staff)
            server, _ = communities[0]
            await request(
                client,
                "POST",
                f"/api/v1/servers/{server['id']}/suspension",
                account=staff,
                json={},
            )
            await assert_counts(client, staff, [4, 2, 2])
            await request(
                client,
                "DELETE",
                f"/api/v1/servers/{server['id']}",
                expected=202,
                account=staff,
                json={"confirm_server_name": server["name"]},
            )
            await assert_counts(client, staff, [4, 2, 2])
            await lifecycle(client, staff, target)
            await assert_counts(client, staff, [4, 2, 2])
    finally:
        await engine.dispose()
    print(
        "DIS-88 Gateway acceptance passed: UTC counts, staff enforcement, "
        "retained aggregates and session lifecycle."
    )


async def verify_local_graphs(client, staff):
    """Read actual owner exports through a staff grant without disclosing the URL."""
    response = await request(client, "GET", PATHS[0] + "/datadog-embed", account=staff)
    url = urlsplit(response.json()["url"])
    assert url.scheme == "http" and url.netloc == "127.0.0.1:18007"
    async with httpx.AsyncClient(
        base_url="http://datadog-emulator:8080", timeout=3
    ) as graphs:
        path = url.path + "?" + url.query
        page = await graphs.get(path)
        assert page.status_code == 200
        assert (await graphs.get(path)).status_code == 403
        session = re.search(r'data-session="([^"]+)"', page.text)[1]
        expected = {
            "active_users_daily": 4,
            "servers_created_daily": 2,
            "messages_sent_daily": 2,
        }
        async with asyncio.timeout(30):
            while True:
                snapshot = await graphs.get(
                    "/api/metrics", headers={"Authorization": "Bearer " + session}
                )
                assert snapshot.status_code == 200
                data = snapshot.json()
                if all(
                    data["discordia.usage." + metric]
                    and data["discordia.usage." + metric][-1]["value"] == count
                    for metric, count in expected.items()
                ):
                    break
                await asyncio.sleep(1)
        assert (
            "<svg" not in page.text
        )  # Local JS renders these from authenticated live data.
        assert (await graphs.get("/dashboard.js")).status_code == 200
        assert (await graphs.get("/api/metrics")).status_code == 403
    print(
        "Local Datadog acceptance passed: real owner gauges, signed iframe and replay rejection."
    )


if __name__ == "__main__":
    asyncio.run(main())
