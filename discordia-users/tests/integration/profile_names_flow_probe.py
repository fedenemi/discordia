"""Verify name minimization using real authorized voice participant identities.

Run inside the isolated Compose Communications image, which already provides
HTTP/WebSocket clients. Accounts and credentials remain in memory; failures print
only a fixed stage and exception type, never HTTP bodies or authentication data.
"""

import asyncio
import json
from uuid import uuid4

import httpx
from websockets.asyncio.client import connect

BASE = "http://gateway:8000"
stage = "registration"


async def request(client, method, path, account=None, payload=None, expected=200):
    headers = {"Authorization": f"Bearer {account['access_token']}"} if account else {}
    response = await client.request(method, BASE + path, json=payload, headers=headers)
    assert response.status_code == expected, "Unexpected status"
    return response


async def receive(socket, kind):
    async with asyncio.timeout(15):
        while True:
            event = json.loads(await socket.recv())
            assert event["type"] != "error", "Voice admission failed"
            if event["type"] == kind:
                return event


async def verify_names(client, account, participant):
    global stage
    path = "/api/v1/users/profile-names"
    user_id = participant["user_id"]
    stage = "real voice user ID and minimal response"
    assert user_id != participant["participant_id"]
    body = {"user_ids": [user_id, str(uuid4()), user_id]}
    response = await request(client, "POST", path, account, body)
    assert response.json() == [
        {"user_id": user_id, "name": "Ana", "avatar": None, "custom_status": ""}
    ], "Unexpected profile summary"
    assert response.headers["cache-control"] == "no-store"
    stage = "authenticated name visibility without shared membership"
    outsider = (
        await request(
            client,
            "POST",
            "/api/v1/users",
            payload={
                "display_name": "Otra persona",
                "email": f"outside-{uuid4()}@example.com",
                "password": "Profile-names-test-123",
                "refresh_token_delivery": "body",
            },
            expected=201,
        )
    ).json()
    response = await request(client, "POST", path, outsider, body)
    assert response.json() == [
        {"user_id": user_id, "name": "Ana", "avatar": None, "custom_status": ""}
    ], "Unexpected profile summary"
    stage = "current renamed profile"
    renamed = await client.patch(
        BASE + "/api/v1/users/me/profile",
        headers={"Authorization": f"Bearer {account['access_token']}"},
        data={"name": "Ana actualizada"},
    )
    assert renamed.status_code == 200
    response = await request(client, "POST", path, account, body)
    assert response.json() == [
        {"user_id": user_id, "name": "Ana actualizada", "avatar": None, "custom_status": ""}
    ]
    stage = "custom status visibility and clearing"
    own_headers = {"Authorization": f"Bearer {account['access_token']}"}
    saved = await client.patch(
        BASE + "/api/v1/users/me/profile",
        headers=own_headers,
        data={"custom_status": "  Studying  "},
    )
    assert saved.status_code == 200 and saved.json()["custom_status"] == "Studying"
    response = await request(client, "POST", path, outsider, body)
    assert response.json()[0]["custom_status"] == "Studying"
    cleared = await client.patch(
        BASE + "/api/v1/users/me/profile", headers=own_headers, data={"custom_status": ""}
    )
    assert cleared.status_code == 200 and cleared.json()["custom_status"] == ""
    response = await request(client, "POST", path, outsider, body)
    assert response.json()[0]["custom_status"] == ""
    stage = "bounds and authentication"
    await request(client, "POST", path, account, {"user_ids": [user_id] * 51}, 422)
    await request(client, "POST", path, payload=body, expected=401)
    forged = await client.post(BASE + path, json=body, headers={"X-Discordia-User-Id": user_id})
    assert forged.status_code == 401
    stage = "logout rejects the previously valid access token"
    await request(
        client,
        "DELETE",
        "/api/v1/users/sessions/current",
        payload={"refresh_token": account["refresh_token"]},
        expected=204,
    )
    await request(client, "POST", path, account, body, 401)


async def main():
    global stage
    async with httpx.AsyncClient(timeout=10) as client:
        account = (
            await request(
                client,
                "POST",
                "/api/v1/users",
                payload={
                    "display_name": "Ana",
                    "email": f"names-{uuid4()}@example.com",
                    "password": "Profile-names-test-123",
                    "refresh_token_delivery": "body",
                },
                expected=201,
            )
        ).json()
        stage = "real Servers channel"
        server = (
            await request(
                client,
                "POST",
                "/api/v1/servers",
                account,
                {"name": "Names test", "request_id": str(uuid4())},
                201,
            )
        ).json()
        channel = next(c["id"] for c in server["channels"] if c["kind"] == "voice")
        stage = "Gateway authenticated voice admission"
        async with connect(
            "ws://gateway:8000/ws",
            subprotocols=["discordia.auth.v1", f"discordia.jwt.{account['access_token']}"],
        ) as socket:
            await receive(socket, "connected")
            await socket.send(
                json.dumps(
                    {
                        "type": "voice_join",
                        "request_id": str(uuid4()),
                        "server_id": server["server"]["id"],
                        "channel_id": channel,
                    }
                )
            )
            participant = (await receive(socket, "voice_joined"))["participant"]
            await verify_names(client, account, participant)
    print("Real voice ID, current names/status, bounds, forged identity and logout: passed")


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except Exception as error:
        print(f"Profile names probe failed at {stage}: {type(error).__name__}", flush=True)
        raise SystemExit(1) from None
