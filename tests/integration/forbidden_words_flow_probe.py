"""Exercise filtering against real Servers and durable channel messaging.

The isolated runner stops and restarts Servers while the same socket stays open.
Only stage markers and safe labels are written outside this process.
"""

import asyncio
import json
from pathlib import Path
from uuid import uuid4

import httpx
from search_flow_probe import account, api
from websockets.asyncio.client import connect

STATE = Path("/probe-state")


async def receive(socket):
    async with asyncio.timeout(15):
        return json.loads(await socket.recv())


async def command(socket, payload, expected):
    await socket.send(json.dumps(payload))
    result = await receive(socket)
    assert result["type"] == expected, f"unexpected {result['type']}"
    return result


async def signal_and_wait(name):
    (STATE / name).touch()
    async with asyncio.timeout(90):
        while not (STATE / f"{name}-continue").exists():
            await asyncio.sleep(0.1)


async def main():
    async with httpx.AsyncClient(timeout=20) as client:
        owner = await account(client, "Filter owner")
        created = await api(
            client,
            "POST",
            "/api/v1/servers",
            owner,
            {"name": "Filter acceptance", "request_id": str(uuid4())},
            expected=201,
        )
        server = created["server"]["id"]
        channel = next(c["id"] for c in created["channels"] if c["kind"] == "text")
        path = f"/api/v1/servers/{server}/forbidden-words"
        policy = await api(client, "GET", path, owner)
        policy = await api(
            client,
            "PUT",
            path,
            owner,
            {"words": ["sol"], "forbidden_words_version": policy["forbidden_words_version"]},
        )
        async with connect(
            "ws://gateway:8000/ws",
            open_timeout=5,
            additional_headers={"Authorization": f"Bearer {owner['access_token']}"},
        ) as socket:
            assert (await receive(socket))["type"] == "connected"
            send = {
                "type": "send_message",
                "server_id": server,
                "channel_id": channel,
                "client_message_id": str(uuid4()),
                "content": "Una solución",
            }
            saved = (await command(socket, send, "message_ack"))["message"]
            blocked = {**send, "client_message_id": str(uuid4()), "content": "El SOL!"}
            err = await command(socket, blocked, "error")
            assert (
                err["code"] == "forbidden_word"
                and err["client_message_id"] == blocked["client_message_id"]
            )
            edit = {
                "type": "edit_message",
                "channel_id": channel,
                "message_id": saved["id"],
                "content": "sol",
            }
            err = await command(socket, edit, "error")
            assert err["code"] == "forbidden_word" and err["message_id"] == saved["id"]
            history = await api(client, "GET", f"/api/v1/messages/channels/{channel}", owner)
            assert len(history["items"]) == 1 and history["items"][0]["content"] == send["content"]
            policy = await api(
                client,
                "PUT",
                path,
                owner,
                {
                    "words": ["solución"],
                    "forbidden_words_version": policy["forbidden_words_version"],
                },
            )
            replay = await command(socket, send, "message_ack")
            assert replay["message"]["id"] == saved["id"]
            err = await command(socket, {**send, "client_message_id": str(uuid4())}, "error")
            assert err["code"] == "forbidden_word"
            await signal_and_wait("stop-servers")
            outage = {**send, "client_message_id": str(uuid4()), "content": "safe during outage"}
            err = await command(socket, outage, "error")
            assert (
                err["code"] == "message_filter_unavailable"
                and err["client_message_id"] == outage["client_message_id"]
            )
            await signal_and_wait("restart-servers")
            accepted = await command(socket, outage, "message_ack")
            assert int(accepted["message"]["sequence"]) == int(saved["sequence"]) + 1
            print("Forbidden-word filtering, live update, retries and Servers recovery passed.")


if __name__ == "__main__":
    asyncio.run(main())
