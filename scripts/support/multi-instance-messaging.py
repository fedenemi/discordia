"""Prove authenticated messaging across two Communications processes.

The probe runs through Kong rather than addressing service containers directly. It
checks authorization denial, durable acknowledgement, cross-instance live delivery, a
message genuinely missed while disconnected, cursor recovery from MongoDB, and closure
of sockets established before account revocation. Files under ``/test-state``
synchronize only test-controller observations; they are not part of the application
protocol.
"""

from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
from uuid import uuid4

from websockets.asyncio.client import connect
from websockets.exceptions import ConnectionClosed


async def _receive_json(websocket) -> dict[str, object]:
    """Bound every expected socket event so a broken assertion cannot hang CI.

    JSON decoding is intentionally strict: the runtime proof should fail if Gateway or
    Communications returns a non-contract frame rather than silently treating it as a
    partial success.
    """
    return json.loads(await asyncio.wait_for(websocket.recv(), timeout=5))


async def main() -> None:
    """Run the ordered end-to-end proof while preserving causal meaning.

    Two simultaneous sockets establish independent process queues before the first
    message proves live copies. The recipient then disconnects before sequence two is
    persisted, making ``after=1`` recovery evidence of MongoDB history rather than a
    leftover live frame. Finally, two sockets remain connected across revocation so
    the test distinguishes asynchronous eviction on both Communications instances
    from rejection of a new handshake.
    """
    url = os.environ["TEST_GATEWAY_WEBSOCKET_URL"]
    headers = {"Authorization": f"Bearer {os.environ['TEST_ACCESS_TOKEN']}"}
    server_id = os.environ["TEST_SERVER_ID"]
    channel_id = os.environ["TEST_CHANNEL_ID"]
    denied_channel_id = os.environ["TEST_DENIED_CHANNEL_ID"]
    state_directory = Path("/test-state")

    result: dict[str, object]
    async with connect(url, additional_headers=headers, open_timeout=5) as sender:
        assert await _receive_json(sender) == {"type": "connected"}
        async with connect(
            url, additional_headers=headers, open_timeout=5
        ) as recipient:
            assert await _receive_json(recipient) == {"type": "connected"}

            await sender.send(
                json.dumps({"type": "subscribe", "channel_id": channel_id})
            )
            await recipient.send(
                json.dumps({"type": "subscribe", "channel_id": channel_id})
            )
            await sender.send(
                json.dumps({"type": "subscribe", "channel_id": denied_channel_id})
            )
            assert await _receive_json(sender) == {
                "type": "subscribed",
                "channel_id": channel_id,
            }
            assert await _receive_json(recipient) == {
                "type": "subscribed",
                "channel_id": channel_id,
            }
            denied = await _receive_json(sender)
            assert denied["type"] == "error" and denied["code"] == "forbidden"

            state_directory.mkdir(parents=True, exist_ok=True)
            (state_directory / "subscribed").touch()
            for _ in range(100):
                if (state_directory / "continue").exists():
                    break
                await asyncio.sleep(0.1)
            else:
                raise TimeoutError("test controller did not inspect fan-out bindings")

            first_client_message_id = str(uuid4())
            await sender.send(
                json.dumps(
                    {
                        "type": "send_message",
                        "server_id": server_id,
                        "channel_id": channel_id,
                        "client_message_id": first_client_message_id,
                        "content": "Cross-instance hello",
                    }
                )
            )
            first_acknowledgement = await _receive_json(sender)
            sender_event = await _receive_json(sender)
            recipient_event = await _receive_json(recipient)
            assert first_acknowledgement["type"] == "message_ack"
            assert sender_event == recipient_event
            assert sender_event["message"] == first_acknowledgement["message"]

        # The recipient is now disconnected. Persist another message that it can
        # obtain only from MongoDB recovery, not from its former transient queue.
        client_message_id = str(uuid4())
        await sender.send(
            json.dumps(
                {
                    "type": "send_message",
                    "server_id": server_id,
                    "channel_id": channel_id,
                    "client_message_id": client_message_id,
                    "content": "Missed while disconnected",
                }
            )
        )
        acknowledgement = await _receive_json(sender)
        sender_event = await _receive_json(sender)
        assert acknowledgement["type"] == "message_ack"
        assert sender_event["message"] == acknowledgement["message"]

        result = {
            "client_message_id": client_message_id,
            "message_id": acknowledgement["message"]["id"],
            "sequence": acknowledgement["message"]["sequence"],
            "denied_channel": denied["code"],
        }

        async with connect(
            url, additional_headers=headers, open_timeout=5
        ) as reconnecting:
            assert await _receive_json(reconnecting) == {"type": "connected"}
            await reconnecting.send(
                json.dumps({"type": "subscribe", "channel_id": channel_id, "after": 1})
            )
            recovered = await _receive_json(reconnecting)
            assert recovered["type"] == "message_created"
            for field in (
                "id",
                "server_id",
                "channel_id",
                "author_id",
                "client_message_id",
                "sequence",
                "content",
            ):
                assert recovered["message"][field] == acknowledgement["message"][field]
            assert await _receive_json(reconnecting) == {
                "type": "subscribed",
                "channel_id": channel_id,
            }

        async with connect(
            url, additional_headers=headers, open_timeout=5
        ) as revocation_peer:
            assert await _receive_json(revocation_peer) == {"type": "connected"}
            result_path = state_directory / "result.json"
            result_path.write_text(json.dumps(result), encoding="utf-8")
            (state_directory / "ready-for-revocation").touch()
            for _ in range(150):
                if (state_directory / "revocation-complete").exists():
                    break
                await asyncio.sleep(0.1)
            else:
                raise TimeoutError("test controller did not perform revocation")

            close_codes = []
            for websocket in (sender, revocation_peer):
                revoked = await _receive_json(websocket)
                assert revoked == {
                    "type": "error",
                    "code": "forbidden",
                    "message": "Access revoked",
                }
                try:
                    await asyncio.wait_for(websocket.recv(), timeout=5)
                except ConnectionClosed as closed:
                    close_codes.append(closed.code)
                else:
                    raise AssertionError("revoked socket remained open")

            result["established_sockets_revoked"] = len(close_codes)
            result["revocation_close_codes"] = close_codes
            result_path.write_text(json.dumps(result), encoding="utf-8")


if __name__ == "__main__":
    asyncio.run(main())
