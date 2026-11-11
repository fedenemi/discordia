"""Exercise real Gateway identity, Users policy and two-instance private messaging.

All identities and tokens belong to this disposable fixture. Output contains only
fixed assertion labels; HTTP bodies, socket payloads and credentials remain private.
"""

import asyncio
import json
from contextlib import AsyncExitStack
from pathlib import Path
from uuid import uuid4

import httpx
from websockets.asyncio.client import connect

BASE = "http://gateway:8000"
STATE = Path("/dm-state")
stage = "bootstrap"


async def receive(socket, kind, predicate=lambda _: True):
    async with asyncio.timeout(15):
        while True:
            frame = json.loads(await socket.recv())
            if frame.get("type") == "dm.error.v1" and kind != "dm.error.v1":
                raise AssertionError("unexpected private command failure")
            if frame["type"] == kind and predicate(frame):
                return frame


async def request(client, method, path, account=None, body=None, expected=200):
    response = await client.request(
        method,
        BASE + path,
        json=body,
        headers={"Authorization": "Bearer " + account["access_token"]} if account else {},
    )
    if response.status_code != expected:
        print(f"Unexpected HTTP status {response.status_code} at {stage}", flush=True)
        raise AssertionError("unexpected HTTP status")
    return response.json() if response.content else None


async def register(client):
    return await request(
        client,
        "POST",
        "/api/v1/users",
        body={
            "email": f"dm-{uuid4()}@example.com",
            "display_name": "DM learner",
            "password": "DmTestPassword123",
            "refresh_token_delivery": "body",
        },
        expected=201,
    )


async def open_socket(stack, account):
    socket = await stack.enter_async_context(
        connect(
            "ws://gateway:8000/ws",
            additional_headers={"Authorization": "Bearer " + account["access_token"]},
        )
    )
    await receive(socket, "connected")
    await receive(socket, "dm.ready.v1")
    return socket


async def send(socket, recipient, content="Hello", attempt=None):
    command = {
        "type": "dm.send.v1",
        "recipient_id": recipient,
        "client_message_id": attempt or str(uuid4()),
        "content": content,
    }
    await socket.send(json.dumps(command))
    return (await receive(socket, "dm.message_ack.v1"))["message"]


async def barrier():
    (STATE / "ready").touch()
    async with asyncio.timeout(60):
        while not (STATE / "continue").exists():
            await asyncio.sleep(0.1)


async def recent_activity(client, prefix, alice, bob, outsider, first, second):
    """Prove Gateway recipient isolation and the content-free recent read on real owners."""
    received = await request(client, "GET", prefix + "/recent-activity", bob)
    sent_back = await request(client, "GET", prefix + "/recent-activity", alice)
    assert [item["id"] for item in received["items"]] == [first["id"]]
    assert [item["id"] for item in sent_back["items"]] == [second["id"]]
    assert received["lookback_days"] == 30
    assert set(received["items"][0]) == {
        "id",
        "conversation_id",
        "author_id",
        "sequence",
        "created_at",
    }
    assert (await request(client, "GET", prefix + "/recent-activity", outsider))["items"] == []
    await request(
        client, "GET", prefix + "/recent-activity?cursor=" + first["id"], alice, expected=422
    )


async def verify():
    global stage
    async with httpx.AsyncClient(timeout=15) as client, AsyncExitStack() as stack:
        alice, bob, outsider = [await register(client) for _ in range(3)]
        alice_id, bob_id = alice["identity"]["user_id"], bob["identity"]["user_id"]
        (STATE / "user").write_text(bob_id)
        # Sequential Gateway handshakes use its single-worker round robin. Bob has
        # one session on each backend; the controller verifies both broker bindings.
        a = await open_socket(stack, alice)
        b = await open_socket(stack, bob)
        b2 = await open_socket(stack, bob)
        await barrier()
        prefix = "/api/v1/messages/direct-conversations"
        stage = "no-empty-conversation"
        await request(client, "GET", prefix + "/with/" + bob_id, alice, expected=404)
        stage = "first-send-and-two-instance-copy"
        attempt = str(uuid4())
        first = await send(a, bob_id, attempt=attempt)
        event = await receive(b, "dm.message_created.v1")
        assert event["message"] == first
        assert (await receive(b2, "dm.message_created.v1"))["message"] == first
        assert first["sequence"] == "1"
        conversation_id = first["conversation_id"]
        path = prefix + "/" + conversation_id + "/messages"
        second = await send(b, alice_id)
        assert second["conversation_id"] == conversation_id and second["sequence"] == "2"
        await receive(a, "dm.message_created.v1", lambda f: f["message"]["id"] == second["id"])
        stage = "idempotency-and-private-history"
        replayed = await send(a, bob_id, attempt=attempt)
        if replayed != first:
            fields = sorted(key for key in first if first[key] != replayed.get(key))
            print("Replay differing fields: " + ", ".join(fields), flush=True)
            raise AssertionError("replayed message differs")
        await a.send(
            json.dumps(
                {
                    "type": "dm.send.v1",
                    "recipient_id": bob_id,
                    "client_message_id": attempt,
                    "content": "Different",
                }
            )
        )
        assert (await receive(a, "dm.error.v1"))["code"] == "conflict"
        for account in (alice, bob):
            listing = await request(client, "GET", prefix, account)
            assert [item["id"] for item in listing["items"]] == [conversation_id]
        await request(client, "GET", path, outsider, expected=404)
        await request(client, "GET", prefix + "/with/" + alice_id, outsider, expected=404)
        page = await request(client, "GET", path + "?limit=1", bob)
        assert page["has_more"] and page["through"] == "2"
        stage = "recipient-only-recent-metadata"
        await recent_activity(client, prefix, alice, bob, outsider, first, second)
        stage = "author-mutations"
        await b.send(
            json.dumps(
                {
                    "type": "dm.edit.v1",
                    "conversation_id": conversation_id,
                    "message_id": first["id"],
                    "content": "Unauthorized",
                }
            )
        )
        assert (await receive(b, "dm.error.v1"))["code"] == "not_found"
        await a.send(
            json.dumps(
                {
                    "type": "dm.edit.v1",
                    "conversation_id": conversation_id,
                    "message_id": first["id"],
                    "content": "Edited",
                }
            )
        )
        edited = (await receive(a, "dm.message_edit_ack.v1"))["message"]
        assert edited["revision"] == 1 and edited["sequence"] == "1"
        assert (await receive(b, "dm.message_updated.v1"))["message"] == edited
        assert (await receive(b2, "dm.message_updated.v1"))["message"] == edited
        deletion = {
            "type": "dm.delete.v1",
            "conversation_id": conversation_id,
            "message_id": first["id"],
        }
        await a.send(json.dumps(deletion))
        deleted = (await receive(a, "dm.message_delete_ack.v1"))["message"]
        assert deleted["content"] is None and deleted["revision"] == 2
        assert (await receive(b, "dm.message_deleted.v1"))["message"] == deleted
        await a.send(json.dumps(deletion))
        assert (await receive(a, "dm.message_delete_ack.v1"))["message"] == deleted
        stage = "unknown-self-and-forged-identity"
        for target, extra, code in (
            (str(uuid4()), {}, "not_found"),
            (alice_id, {}, "invalid_request"),
            (bob_id, {"author_id": bob_id}, "invalid_request"),
        ):
            await a.send(
                json.dumps(
                    {
                        "type": "dm.send.v1",
                        "recipient_id": target,
                        "client_message_id": str(uuid4()),
                        "content": "Hello",
                        **extra,
                    }
                )
            )
            assert (await receive(a, "dm.error.v1"))["code"] == code
        stage = "offline-and-finite-recovery"
        await b.close()
        await b2.close()
        offline = await send(a, bob_id, content="Offline")
        assert offline["sequence"] == "3"
        # The first page's durable boundary excludes a send that committed later.
        bounded = await request(client, "GET", path + "?after=1&through=" + page["through"], bob)
        assert [item["sequence"] for item in bounded["items"]] == ["2"]
        b = await open_socket(stack, bob)
        replay = await request(client, "GET", path + "?after=2", bob)
        assert replay["items"] == [offline]
        refreshed = await request(client, "GET", path, bob)
        assert refreshed["items"][0] == deleted
        stage = "directed-block-history-and-unblock"
        await request(client, "PUT", "/api/v1/users/me/blocks/" + alice_id, bob, expected=204)
        await a.send(
            json.dumps(
                {
                    "type": "dm.send.v1",
                    "recipient_id": bob_id,
                    "client_message_id": str(uuid4()),
                    "content": "Blocked",
                }
            )
        )
        assert (await receive(a, "dm.error.v1"))["code"] == "not_found"
        retained = await request(client, "GET", path, bob)
        assert [item["sequence"] for item in retained["items"]] == ["1", "2", "3"]
        opposite = await send(b, alice_id, content="Directional")
        assert opposite["sequence"] == "4"
        assert (
            await receive(
                a, "dm.message_created.v1", lambda f: f["message"]["id"] == opposite["id"]
            )
        )["message"] == opposite
        await request(client, "DELETE", "/api/v1/users/me/blocks/" + alice_id, bob, expected=204)
        restored = await send(a, bob_id, content="Restored")
        assert restored["sequence"] == "5"
        stage = "logout-cleanup"
        await request(
            client,
            "DELETE",
            "/api/v1/users/sessions/current",
            bob,
            {"refresh_token": bob["refresh_token"]},
            expected=204,
        )
        async with asyncio.timeout(15):
            await b.wait_closed()
        assert b.close_code == 1008
        await request(client, "GET", path, bob, expected=401)
        # Another user's authenticated socket remains usable after Bob's revocation.
        assert (await send(a, bob_id))["sequence"] == "6"
        print(
            "DM runtime cases passed: pair creation, both directions, two-process copy, "
            "retry conflict, participant isolation, author mutations, offline recovery, "
            "recipient-only recent metadata, directed block, retained history, unblock, logout.",
            flush=True,
        )


if __name__ == "__main__":
    try:
        asyncio.run(verify())
    except Exception:
        print(f"DM runtime failure at {stage}", flush=True)
        raise SystemExit(1) from None
