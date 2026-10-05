"""Send real Gateway chat writes for the isolated live-unread acceptance probe.

The probe owns fixture identities and assertions; this adapter owns a bounded
WebSocket connection and durable acknowledgement. A race setup runs only after
authentication and subscription, so connection setup does not consume the short
database-lock window. No service, message, or commit is mocked.
"""

import asyncio
import json
from time import CLOCK_BOOTTIME, clock_gettime_ns
from uuid import uuid4

from websockets.asyncio.client import connect


async def send_message(scope, token, endpoint, require, *, channel=None,
                       subscribe=True, before_send=None):
    """Persist chat and return its real acknowledged sequence without payloads.

The optional async setup establishes the race's database barrier after the real
socket is ready, before sending activity. It does not alter request deadlines or
substitute a projection commit; the controller must still observe PostgreSQL.
    The owner can write while a member's view grant is temporarily removed.
    Broker failure may follow MongoDB acknowledgement; it is not proof that the
    Notifications projection committed.
"""
    channel = channel or scope["channel_id"]
    async with connect(endpoint, additional_headers={"Authorization": "Bearer " + token},
                       open_timeout=4, max_size=512 * 1024) as socket:
        require(json.loads(await asyncio.wait_for(socket.recv(), 4)) == {"type": "connected"},
                "chat_connected")
        if subscribe:
            await socket.send(json.dumps({"type": "subscribe", "channel_id": channel}))
            require(json.loads(await asyncio.wait_for(socket.recv(), 4))["type"] == "subscribed",
                    "chat_subscribed")
        if before_send is not None:
            await before_send()
        started = clock_gettime_ns(CLOCK_BOOTTIME)
        await socket.send(json.dumps({"type": "send_message", "server_id": scope["server_id"],
            "channel_id": channel, "client_message_id": str(uuid4()), "content": "Acceptance activity"}))
        async with asyncio.timeout(5):
            while True:
                response = json.loads(await socket.recv())
                if response["type"] == "message_ack":
                    message = response["message"]
                    require(message["channel_id"] == channel and message["server_id"] == scope["server_id"],
                            "chat_identity")
                    return {"sequence": str(message["sequence"]), "started_ns": started,
                            "ack_ns": clock_gettime_ns(CLOCK_BOOTTIME), "channel_id": channel}
                require(response["type"] != "error", "chat_write")
