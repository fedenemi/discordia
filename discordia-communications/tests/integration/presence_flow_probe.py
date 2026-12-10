"""Exercise Gateway, Users and two Communications instances in a disposable stack."""

import asyncio
import json
from contextlib import AsyncExitStack
from pathlib import Path
from uuid import uuid4

import httpx
from websockets.asyncio.client import connect

BASE = "http://gateway:8000"
STATE = Path("/presence-state")


async def receive(socket, kind, status=None, timeout=15):
    async with asyncio.timeout(timeout):
        while True:
            frame = json.loads(await socket.recv())
            if frame.get("type") == "presence.error.v1":
                raise AssertionError("presence control failed")
            if frame.get("type") == kind and (
                status is None or any(item["status"] == status for item in frame["statuses"])
            ):
                return frame


async def register(client):
    response = await client.post(
        BASE + "/api/v1/users",
        json={
            "email": f"presence-{uuid4()}@example.com",
            "display_name": "Presence learner",
            "password": "TestPassword123",
            "refresh_token_delivery": "body",
        },
    )
    assert response.status_code == 201
    return response.json()


async def socket_for(stack, account):
    socket = await stack.enter_async_context(
        connect(
            "ws://gateway:8000/ws",
            additional_headers={"Authorization": "Bearer " + account["access_token"]},
        )
    )
    await receive(socket, "connected")
    return socket


async def set_preference(client, account, value):
    response = await client.patch(
        BASE + "/api/v1/users/me/profile",
        data={"activity_preference": value},
        headers={"Authorization": "Bearer " + account["access_token"]},
    )
    assert response.status_code == 200


async def barrier(name):
    """Coordinate fault injection without sending credentials to the controller."""
    (STATE / name).touch()
    async with asyncio.timeout(30):
        while not (STATE / (name + "-done")).exists():
            await asyncio.sleep(0.1)


async def await_offline_after_process_loss(sockets):
    async def surviving(socket):
        try:
            return await receive(socket, "presence.changed.v1", "offline", timeout=45)
        except Exception:
            return None

    results = await asyncio.gather(*(surviving(socket) for socket in sockets))
    assert sum(result is not None for result in results) == 1


async def verify():
    async with httpx.AsyncClient(timeout=15) as client, AsyncExitStack() as stack:
        observer, target = await register(client), await register(client)
        watched = target["identity"]["user_id"]
        observers = [await socket_for(stack, observer), await socket_for(stack, observer)]
        active = await socket_for(stack, target)
        await active.send(json.dumps({"type": "presence.heartbeat.v1", "active": True}))
        await receive(active, "presence.heartbeat_ack.v1")
        for socket in observers:
            await socket.send(
                json.dumps(
                    {
                        "type": "presence.subscribe.v1",
                        "subscription_id": str(uuid4()),
                        "user_ids": [watched],
                    }
                )
            )
            await receive(socket, "presence.snapshot.v1", "online")
        for preference, status in [
            ("invisible", "offline"),
            ("automatic", "online"),
            ("do_not_disturb", "do_not_disturb"),
        ]:
            await set_preference(client, target, preference)
            for socket in observers:
                await receive(socket, "presence.changed.v1", status)
        await set_preference(client, target, "automatic")
        for socket in observers:
            await receive(socket, "presence.changed.v1", "online")
        await active.send(json.dumps({"type": "presence.heartbeat.v1", "active": True}))
        await receive(active, "presence.heartbeat_ack.v1")
        await barrier("pause-broker")
        await set_preference(client, target, "invisible")
        for socket in observers:
            await receive(socket, "presence.changed.v1", "offline", timeout=15)
        await barrier("resume-broker")
        await set_preference(client, target, "automatic")
        for socket in observers:
            await receive(socket, "presence.changed.v1", "online", timeout=15)
        await active.send(json.dumps({"type": "presence.heartbeat.v1", "active": True}))
        await receive(active, "presence.heartbeat_ack.v1")
        await barrier("kill-primary")
        await await_offline_after_process_loss(observers)
    print("Presence Gateway, Users, broker recovery and process-loss flow passed.")


if __name__ == "__main__":
    asyncio.run(verify())
