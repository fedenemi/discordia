"""Exercise authenticated image/PDF sends, history, recovery and durable cleanup.

The runner owns real Users, Servers, Gateway, two Communications instances and
private storage. Output contains only fixed assertion labels; tokens stay in memory.
"""

import asyncio
import hashlib
import json
from contextlib import AsyncExitStack
from io import BytesIO
from pathlib import Path
from urllib.parse import parse_qs, urlparse
from uuid import UUID, uuid4

import httpx
from PIL import Image
from pypdf import PdfWriter
from search_flow_probe import account, api
from websockets.asyncio.client import connect

from app.core.config import Settings
from app.db.client import create_mongo_client

BASE = "http://gateway:8000"
STATE = Path("/attachments-state")


async def storage_signal(name):
    (STATE / name).touch()
    async with asyncio.timeout(60):
        while not (STATE / (name + "-done")).exists():
            await asyncio.sleep(0.1)


async def receive(socket, kind, message_id=None):
    async with asyncio.timeout(20):
        while True:
            event = json.loads(await socket.recv())
            assert event["type"] not in {"error", "dm.error.v1"}, "Message command rejected"
            if event["type"] == kind and (
                message_id is None or event["message"]["id"] == message_id
            ):
                return event


async def upload(client, owner, attempt, destination, data, mime):
    identifier = str(uuid4())
    body = {
        "id": identifier,
        "client_message_id": attempt,
        **destination,
        "filename": "test.pdf" if mime == "application/pdf" else "test.png",
        "content_type": mime,
        "size": len(data),
        "sha256": hashlib.sha256(data).hexdigest(),
    }
    ref = await api(client, "POST", "/api/v1/messages/attachments", owner, body, expected=201)
    response = await client.put(
        BASE + ref["url"],
        content=data,
        headers={"Authorization": "Bearer " + owner["access_token"]},
    )
    assert response.status_code == 200, "Binary upload rejected"
    assert response.headers["cache-control"] == "no-store"
    return ref


async def verify_download(client, owner, ref, data, status=200):
    response = await client.get(
        BASE + ref["url"],
        headers={
            "Authorization": "Bearer " + owner["access_token"],
        },
    )
    assert response.status_code == status, "Download authorization failed"
    assert response.headers["cache-control"] == "no-store"
    if status == 200:
        assert response.content == data
        assert "location" not in response.headers


async def socket(stack, user):
    connection = await stack.enter_async_context(
        connect(
            "ws://gateway:8000/ws",
            additional_headers={
                "Authorization": "Bearer " + user["access_token"],
            },
        )
    )
    await receive(connection, "connected")
    await receive(connection, "dm.ready.v1")
    return connection


async def main():
    image = BytesIO()
    Image.new("RGB", (3, 3), "blue").save(image, "PNG")
    pdf = BytesIO()
    writer = PdfWriter()
    writer.add_blank_page(width=72, height=72)
    writer.write(pdf)
    settings = Settings()
    mongo = create_mongo_client(settings.mongodb)
    db = mongo[settings.mongodb.name]
    try:
        async with httpx.AsyncClient(timeout=60) as client, AsyncExitStack() as stack:
            alice, bob, outsider = [await account(client, n) for n in ("Alice", "Bob", "Other")]
            created = await api(
                client,
                "POST",
                "/api/v1/servers",
                alice,
                {"name": "Attachments", "request_id": str(uuid4())},
                expected=201,
            )
            server = created["server"]["id"]
            channel = next(c["id"] for c in created["channels"] if c["kind"] == "text")
            invitation = await api(
                client, "POST", f"/api/v1/servers/{server}/invitations", alice, {}, expected=201
            )
            token = parse_qs(urlparse(invitation["invite_url"]).fragment)["token"][0]
            await api(
                client,
                "POST",
                "/api/v1/servers/invitations/redeem",
                bob,
                {"token": token},
                expected=201,
            )
            a, b, b2 = [await socket(stack, u) for u in (alice, bob, bob)]
            # Two personal queues prove that both Communications instances are participating.
            attempt = str(uuid4())
            refs = [
                await upload(
                    client, alice, attempt, {"recipient_id": bob["identity"]["user_id"]}, data, mime
                )
                for data, mime in (
                    (image.getvalue(), "image/png"),
                    (pdf.getvalue(), "application/pdf"),
                )
            ]
            await api(
                client,
                "GET",
                "/api/v1/messages/direct-conversations/with/" + bob["identity"]["user_id"],
                alice,
                expected=404,
            )
            for ref in refs:
                await verify_download(client, alice, ref, b"", 404)
            command = {
                "type": "dm.send.v1",
                "recipient_id": bob["identity"]["user_id"],
                "client_message_id": attempt,
                "attachment_ids": [r["id"] for r in refs],
            }
            await a.send(json.dumps(command))
            message = (await receive(a, "dm.message_ack.v1"))["message"]
            assert message["content"] == "" and message["attachments"] == refs
            for recipient in (b, b2):
                assert (await receive(recipient, "dm.message_created.v1", message["id"]))[
                    "message"
                ] == message
            await a.send(json.dumps(command))
            assert (await receive(a, "dm.message_ack.v1"))["message"] == message
            history = await api(
                client,
                "GET",
                "/api/v1/messages/direct-conversations/" + message["conversation_id"] + "/messages",
                bob,
            )
            assert history["items"][0]["attachments"] == refs
            for ref, data in zip(refs, (image.getvalue(), pdf.getvalue()), strict=True):
                await verify_download(client, bob, ref, data)
                await verify_download(client, outsider, ref, b"", 404)
            await api(
                client,
                "PUT",
                "/api/v1/users/me/blocks/" + alice["identity"]["user_id"],
                bob,
                expected=204,
            )
            await verify_download(client, bob, refs[0], image.getvalue())
            await api(
                client,
                "DELETE",
                "/api/v1/users/me/blocks/" + alice["identity"]["user_id"],
                bob,
                expected=204,
            )
            await a.send(
                json.dumps(
                    {
                        "type": "dm.delete.v1",
                        "conversation_id": message["conversation_id"],
                        "message_id": message["id"],
                    }
                )
            )
            tombstone = (await receive(a, "dm.message_delete_ack.v1"))["message"]
            assert tombstone["attachments"] == [] and tombstone["content"] is None
            await verify_download(client, bob, refs[0], b"", 404)
            for recipient in (b, b2):
                await recipient.send(json.dumps({"type": "subscribe", "channel_id": channel}))
                await receive(recipient, "subscribed")
            await a.send(
                json.dumps(
                    {
                        "type": "send_message",
                        "server_id": server,
                        "channel_id": channel,
                        "client_message_id": str(uuid4()),
                        "content": "Recovery baseline",
                    }
                )
            )
            await receive(a, "message_ack")
            channel_attempt = str(uuid4())
            ref = await upload(
                client,
                alice,
                channel_attempt,
                {"channel_id": channel},
                pdf.getvalue(),
                "application/pdf",
            )
            await a.send(
                json.dumps(
                    {
                        "type": "send_message",
                        "server_id": server,
                        "channel_id": channel,
                        "client_message_id": channel_attempt,
                        "attachment_ids": [ref["id"]],
                    }
                )
            )
            saved = (await receive(a, "message_ack"))["message"]
            assert saved["attachments"] == [ref] and saved["content"] == ""
            page = await api(client, "GET", "/api/v1/messages/channels/" + channel, alice)
            assert page["items"][-1]["attachments"] == [ref]
            for recipient in (b, b2):
                assert (await receive(recipient, "message_created", saved["id"]))["message"][
                    "attachments"
                ] == [ref]
            retry = {
                "type": "send_message",
                "server_id": server,
                "channel_id": channel,
                "client_message_id": channel_attempt,
                "attachment_ids": [ref["id"]],
            }
            await a.send(json.dumps(retry))
            assert (await receive(a, "message_ack"))["message"] == saved
            assert await db.messages.count_documents({"channel_id": UUID(channel)}) == 2
            found = await api(
                client,
                "GET",
                f"/api/v1/messages/servers/{server}/search",
                alice,
                params={"author_id": alice["identity"]["user_id"]},
            )
            assert found["items"][0]["attachments"] == [ref]
            recovered = await socket(stack, alice)
            await recovered.send(
                json.dumps({"type": "subscribe", "channel_id": channel, "after": 1})
            )
            assert (await receive(recovered, "message_created", saved["id"]))["message"][
                "attachments"
            ] == [ref]
            await receive(recovered, "subscribed")
            await verify_download(client, alice, ref, pdf.getvalue())
            await storage_signal("stop-cdn")
            await verify_download(client, alice, ref, b"", 503)
            await a.send(
                json.dumps(
                    {"type": "delete_message", "channel_id": channel, "message_id": saved["id"]}
                )
            )
            assert (await receive(a, "message_delete_ack"))["message"]["attachments"] == []
            assert (await db.message_attachments.find_one({"_id": UUID(ref["id"])}))[
                "state"
            ] == "cleanup"
            await storage_signal("restart-cdn")
            async with asyncio.timeout(30):
                while await db.message_attachments.count_documents(
                    {
                        "_id": {"$in": [UUID(r["id"]) for r in [*refs, ref]]},
                        "state": {"$ne": "deleted"},
                    }
                ):
                    await asyncio.sleep(0.2)
            response = await client.get("http://cdn:8000/private/attachments/arbitrary.pdf")
            assert response.status_code == 401
            print(
                "Attachments: image/PDF, two instances, retries, history, "
                "search, reconnect, blocked history, storage recovery and cleanup passed."
            )
    finally:
        await mongo.close()


if __name__ == "__main__":
    asyncio.run(main())
