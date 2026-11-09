"""Exercise mentions resolution against real Servers and durable publication.

Validates the full path: /ws -> Servers (DIS-366) -> MongoDB -> RabbitMQ (DIS-367).
The isolated runner stops and restarts Servers while the same WebSocket stays open.
"""

import asyncio
import json
from pathlib import Path
from urllib.parse import parse_qs, urlparse
from uuid import uuid4

import aio_pika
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
    assert result["type"] == expected, f"unexpected {result['type']}: {result}"
    return result


async def signal_and_wait(name):
    (STATE / name).touch()
    async with asyncio.timeout(90):
        while not (STATE / f"{name}-continue").exists():
            await asyncio.sleep(0.1)


async def poll_queue(queue, timeout=15.0):
    deadline = asyncio.get_running_loop().time() + timeout
    while asyncio.get_running_loop().time() < deadline:
        msg = await queue.get(fail=False)
        if msg is not None:
            return msg
        await asyncio.sleep(0.2)
    raise TimeoutError("Timed out waiting for message in queue")


async def snapshot(client, account, server, channel, sequence):
    """Wait for owned projections while authorization remains on the real Gateway path."""
    async with asyncio.timeout(25):
        while True:
            response = await client.get(
                f"http://gateway:8000/api/v1/notifications/servers/{server}/unread",
                headers={"Authorization": f"Bearer {account['access_token']}"},
                params={"include_mentions": "true", "include_alert_state": "true"},
            )
            assert response.status_code in (200, 503), f"snapshot status {response.status_code}"
            if response.status_code == 200:
                result = response.json()
                if result["mention_state"]["channel_sequences"].get(channel) == sequence:
                    return result
            await asyncio.sleep(0.1)


async def read_to(client, account, server, channel, sequence):
    return await api(
        client,
        "PUT",
        f"/api/v1/notifications/servers/{server}/channels/{channel}/read-progress",
        account,
        {"sequence": str(sequence)},
    )


async def source_event(queue, message_id):
    async with asyncio.timeout(20):
        while True:
            delivery = await poll_queue(queue)
            await delivery.ack()
            event = json.loads(delivery.body)
            if event["payload"]["message_id"] == message_id:
                return event


async def watch_invalidations(socket, invalidated, server):
    while True:
        frame = json.loads(await socket.recv())
        if "delivery_seq" in frame:
            await socket.send(
                json.dumps(
                    {
                        "type": "notification.ack.v1",
                        "subscription_id": frame["subscription_id"],
                        "delivery_seq": frame["delivery_seq"],
                    }
                )
            )
        if frame["type"] == "notification.invalidate.v1" and frame.get("server_id") == server:
            invalidated.set()


async def main():
    async with httpx.AsyncClient(timeout=20) as client:
        owner = await account(client, "Mentions Owner")
        member = await account(client, "Mentions Member")
        created = await api(
            client,
            "POST",
            "/api/v1/servers",
            owner,
            {"name": "Mentions acceptance", "request_id": str(uuid4())},
            expected=201,
        )
        server = created["server"]["id"]
        channel = next(c["id"] for c in created["channels"] if c["kind"] == "text")

        invite = await api(
            client, "POST", f"/api/v1/servers/{server}/invitations", owner, {}, expected=201
        )
        token = parse_qs(urlparse(invite["invite_url"]).fragment)["token"][0]
        await api(
            client,
            "POST",
            "/api/v1/servers/invitations/redeem",
            member,
            {"token": token},
            expected=201,
        )

        member_id = member["identity"]["user_id"]

        rabbit = await aio_pika.connect_robust(
            host="rabbitmq-test",
            port=5672,
            login="discordia_notifications_test",
            password="replace-with-a-rabbitmq-test-password",
            virtualhost="/",
            timeout=5.0,
        )
        ch = await rabbit.channel()
        exchange = await ch.declare_exchange(
            "discordia.events",
            type=aio_pika.ExchangeType.TOPIC,
            durable=True,
        )
        queue = await ch.declare_queue(exclusive=True)
        await queue.bind(exchange, routing_key="communications.message_mentions_created.v1")
        receipts = await ch.declare_queue(exclusive=True)
        await receipts.bind(exchange, routing_key="notifications.channel_state_deleted.v1")

        recipient_socket = None
        watcher = None
        try:
            recipient_socket = await connect(
                "ws://gateway:8000/ws",
                open_timeout=5,
                additional_headers={"Authorization": f"Bearer {member['access_token']}"},
            )
            assert (await receive(recipient_socket))["type"] == "connected"
            await command(
                recipient_socket,
                {
                    "type": "notification.subscribe.v1",
                    "request_id": str(uuid4()),
                    "generation": "1",
                    "server_ids": [server],
                },
                "notification.ready.v1",
            )
            invalidated = asyncio.Event()
            watcher = asyncio.create_task(
                watch_invalidations(recipient_socket, invalidated, server)
            )
            async with connect(
                "ws://gateway:8000/ws",
                open_timeout=5,
                additional_headers={"Authorization": f"Bearer {owner['access_token']}"},
            ) as socket:
                assert (await receive(socket))["type"] == "connected"

                # 1. Send message with user and @everyone mentions
                default_role = created["server"]["default_role_id"]
                content = f"Hello <@{member_id}>, <@&{default_role}> and @everyone!"
                client_msg_id = str(uuid4())
                send = {
                    "type": "send_message",
                    "server_id": server,
                    "channel_id": channel,
                    "client_message_id": client_msg_id,
                    "content": content,
                }
                ack = await command(socket, send, "message_ack")
                saved = ack["message"]
                mentions = saved.get("mentions", [])
                assert any(m["kind"] == "user" and m["target_id"] == member_id for m in mentions)
                assert any(m["kind"] == "everyone" and m["target_id"] is None for m in mentions)

                # 2. Verify RabbitMQ event publication
                event_delivery = await poll_queue(queue, timeout=15.0)
                await event_delivery.ack()
                event = json.loads(event_delivery.body.decode("utf-8"))
                assert event["type"] == "communications.message_mentions_created.v1"
                payload = event["payload"]
                assert payload["server_id"] == server
                assert payload["channel_id"] == channel
                assert payload["message_id"] == saved["id"]
                assert payload["sequence"] == str(saved["sequence"])
                assert member_id in {r["user_id"] for r in payload["recipients"]}
                current = await api(client, "GET", f"/api/v1/servers/{server}/membership", member)
                assert {"user_id": member_id, "membership_id": current["membership_id"]} in payload[
                    "recipients"
                ]
                assert "recipient_user_ids" not in payload
                assert any(m["kind"] == "role" for m in mentions)
                async with asyncio.timeout(20):
                    await invalidated.wait()
                pending = await snapshot(client, member, server, channel, str(saved["sequence"]))
                assert pending["mention_state"]["membership_id"] == current["membership_id"]

                # 3. Edit message to drop @everyone (preserves user mention)
                edit = {
                    "type": "edit_message",
                    "channel_id": channel,
                    "message_id": saved["id"],
                    "content": f"Hello <@{member_id}> only",
                }
                edit_ack = await command(socket, edit, "message_edit_ack")
                assert edit_ack["message"]["mentions"] == [{"kind": "user", "target_id": member_id}]

                # 4. Edit message to introduce a new token (must remain plain text)
                unapproved_id = str(uuid4())
                edit_new = {
                    "type": "edit_message",
                    "channel_id": channel,
                    "message_id": saved["id"],
                    "content": f"Hello <@{member_id}> and <@{unapproved_id}>",
                }
                edit_ack2 = await command(socket, edit_new, "message_edit_ack")
                assert edit_ack2["message"]["mentions"] == [
                    {"kind": "user", "target_id": member_id}
                ]

                # 5. REST history includes mentions
                history = await api(client, "GET", f"/api/v1/messages/channels/{channel}", owner)
                assert len(history["items"]) == 1
                assert history["items"][0]["mentions"] == [{"kind": "user", "target_id": member_id}]

                # 6. Delete message returns empty mentions
                del_cmd = {
                    "type": "delete_message",
                    "channel_id": channel,
                    "message_id": saved["id"],
                }
                del_ack = await command(socket, del_cmd, "message_delete_ack")
                assert del_ack["message"]["mentions"] == []

                # 7. Outage & recovery
                await signal_and_wait("stop-servers")
                outage_id = str(uuid4())
                outage_send = {
                    "type": "send_message",
                    "server_id": server,
                    "channel_id": channel,
                    "client_message_id": outage_id,
                    "content": f"Hey <@{member_id}> servers are down",
                }
                err = await command(socket, outage_send, "error")
                assert err["code"] in ("mentions_unavailable", "message_filter_unavailable")
                assert err["client_message_id"] == outage_id
                assert err["channel_id"] == channel

                await signal_and_wait("restart-servers")
                recovered_ack = await command(socket, outage_send, "message_ack")
                assert recovered_ack["message"]["client_message_id"] == outage_id
                assert any(
                    m["kind"] == "user" and m["target_id"] == member_id
                    for m in recovered_ack["message"].get("mentions", [])
                )
                # Distinguish the sole recipient from another member with common unread activity.
                await read_to(client, owner, server, channel, recovered_ack["message"]["sequence"])
                invalidated.clear()
                only_member = await command(
                    socket,
                    {**send, "client_message_id": str(uuid4()), "content": f"Only <@{member_id}>"},
                    "message_ack",
                )
                new = only_member["message"]
                original_event = await source_event(queue, new["id"])
                async with asyncio.timeout(20):
                    await invalidated.wait()
                await snapshot(client, member, server, channel, str(new["sequence"]))
                ordinary = await snapshot(client, owner, server, channel, None)
                assert channel in ordinary["unread_channel_ids"]
                await api(
                    client,
                    "PUT",
                    f"/api/v1/notifications/servers/{server}/mute",
                    member,
                    {"muted": True},
                )
                muted = await snapshot(client, member, server, channel, str(new["sequence"]))
                assert muted["alert_state"]["server_muted"]
                await read_to(client, member, server, channel, new["sequence"] - 1)
                await snapshot(client, member, server, channel, str(new["sequence"]))
                await read_to(client, member, server, channel, new["sequence"])
                await snapshot(client, member, server, channel, None)
                await exchange.publish(
                    aio_pika.Message(
                        body=json.dumps(original_event).encode(),
                        delivery_mode=aio_pika.DeliveryMode.PERSISTENT,
                    ),
                    routing_key="communications.message_mentions_created.v1",
                )
                await snapshot(client, member, server, channel, None)
                # A delayed original audience must never transfer to a rejoined membership.
                watcher.cancel()
                await asyncio.gather(watcher, return_exceptions=True)
                watcher = None
                await recipient_socket.close()
                recipient_socket = None
                await api(
                    client,
                    "DELETE",
                    f"/api/v1/servers/{server}/membership/{current['membership_id']}",
                    member,
                    expected=204,
                )
                fresh = await api(
                    client, "POST", f"/api/v1/servers/{server}/invitations", owner, {}, expected=201
                )
                fresh_token = parse_qs(urlparse(fresh["invite_url"]).fragment)["token"][0]
                await api(
                    client,
                    "POST",
                    "/api/v1/servers/invitations/redeem",
                    member,
                    {"token": fresh_token},
                    expected=201,
                )
                rejoined = await api(client, "GET", f"/api/v1/servers/{server}/membership", member)
                assert rejoined["membership_id"] != current["membership_id"]
                await exchange.publish(
                    aio_pika.Message(
                        body=json.dumps(original_event).encode(),
                        delivery_mode=aio_pika.DeliveryMode.PERSISTENT,
                    ),
                    routing_key="communications.message_mentions_created.v1",
                )
                after = await snapshot(client, member, server, channel, None)
                assert after["mention_state"]["membership_id"] == rejoined["membership_id"]
                # Mark-all and channel cleanup run through their real authorized APIs as well.
                final = await command(
                    socket,
                    {
                        **send,
                        "client_message_id": str(uuid4()),
                        "content": f"New membership <@{member_id}>",
                    },
                    "message_ack",
                )
                await snapshot(client, member, server, channel, str(final["message"]["sequence"]))
                await api(client, "POST", "/api/v1/notifications/read-all", member, expected=204)
                await snapshot(client, member, server, channel, None)
                deleting = await command(
                    socket,
                    {
                        **send,
                        "client_message_id": str(uuid4()),
                        "content": f"Before channel deletion <@{member_id}>",
                    },
                    "message_ack",
                )
                await snapshot(
                    client, member, server, channel, str(deleting["message"]["sequence"])
                )
                await api(
                    client,
                    "DELETE",
                    f"/api/v1/servers/{server}/channels/{channel}",
                    owner,
                    {
                        "confirm_channel_name": next(
                            c["name"] for c in created["channels"] if c["id"] == channel
                        )
                    },
                )
                await snapshot(client, member, server, channel, None)
                receipt = await poll_queue(receipts, timeout=20)
                await receipt.ack()
                assert json.loads(receipt.body)["payload"]["channel_id"] == channel
                print(
                    "Membership-aware mentions: event, live invalidation, snapshot, "
                    "reads, rejoin and channel deletion passed."
                )
        finally:
            if watcher is not None:
                watcher.cancel()
                await asyncio.gather(watcher, return_exceptions=True)
            if recipient_socket is not None:
                await recipient_socket.close()
            await receipts.delete(if_unused=False, if_empty=False)
            await queue.delete(if_unused=False, if_empty=False)
            await rabbit.close()


if __name__ == "__main__":
    asyncio.run(main())
