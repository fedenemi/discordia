"""Prove payload live updates across two Communications processes through Kong.

The probe uses only public Gateway routes: it signs in, creates a server, opens
session sockets and creates a role. It checks that every socket of a member
receives the owner-built ``server.role.created`` payload with no HTTP read, that
a signed-in non-member receives nothing, and that the sequence advances from the
value announced in ``gateway.ready.v1``. The wire contract is
``docs/contracts/realtime-gateway-v1.md``.
"""

from __future__ import annotations

import asyncio
import json
import os
import urllib.request
from uuid import uuid4

from websockets.asyncio.client import connect

GATEWAY = os.environ["TEST_GATEWAY_HTTP_URL"]
SOCKET = os.environ["TEST_GATEWAY_WEBSOCKET_URL"]
PASSWORD = os.environ["TEST_ACCOUNT_PASSWORD"]


def _post(path: str, body: dict[str, object], token: str | None = None) -> dict[str, object]:
    """Send one JSON request through Gateway with a bounded wait."""
    headers = {"Content-Type": "application/json"}
    if token is not None:
        headers["Authorization"] = f"Bearer {token}"
    request = urllib.request.Request(
        GATEWAY + path, data=json.dumps(body).encode(), headers=headers, method="POST"
    )
    with urllib.request.urlopen(request, timeout=10) as response:
        return json.loads(response.read())


def _login(email: str) -> str:
    body = {"email": email, "password": PASSWORD, "refresh_token_delivery": "body"}
    return str(_post("/api/v1/users/sessions", body)["access_token"])


async def _receive(websocket) -> dict[str, object]:
    """Bound every expected frame so a missing event fails instead of hanging."""
    return json.loads(await asyncio.wait_for(websocket.recv(), timeout=10))


async def _identify(websocket) -> dict[str, object]:
    assert await _receive(websocket) == {"type": "connected"}
    await websocket.send(json.dumps({"type": "gateway.identify.v1"}))
    ready = await _receive(websocket)
    assert ready["type"] == "gateway.ready.v1", ready
    assert ready["heartbeat_seconds"] == 30 and ready["staff"] is False, ready
    return ready


async def main() -> None:
    """Run the ordered proof; sockets are ready before the role is created."""
    owner = _login("live-owner@example.test")
    outsider = _login("live-outsider@example.test")
    server = _post("/api/v1/servers", {"name": "Live gateway", "request_id": str(uuid4())}, owner)
    # Creation answers with the server and its first channels.
    server_id = str(server["server"]["id"])

    def open_socket(token: str):
        return connect(SOCKET, additional_headers={"Authorization": f"Bearer {token}"})

    # Kong round-robins handshakes, so the owner's two sockets land on different
    # Communications processes; the controller verifies both processes hold a queue.
    async with open_socket(owner) as first, open_socket(owner) as second:
        async with open_socket(outsider) as stranger:
            baselines = [await _identify(first), await _identify(second)]
            assert (await _identify(stranger))["servers"] == []
            for ready in baselines:
                assert [scope["server_id"] for scope in ready["servers"]] == [server_id], ready
            baseline = int(baselines[0]["servers"][0]["live_seq"])

            await first.send(json.dumps({"type": "gateway.heartbeat.v1"}))
            assert await _receive(first) == {"type": "gateway.heartbeat_ack.v1"}

            role = _post(f"/api/v1/servers/{server_id}/roles", {"name": "Moderación"}, owner)
            frames = [await _receive(first), await _receive(second)]
            for frame in frames:
                assert frame == {
                    "type": "gateway.dispatch.v1",
                    "event": "server.role.created",
                    "server_id": server_id,
                    "seq": str(baseline + 1),
                    "data": {"role": role},
                }, frame
            try:
                unexpected = await asyncio.wait_for(stranger.recv(), timeout=2)
            except TimeoutError:
                unexpected = None
            assert unexpected is None, unexpected
    print(json.dumps({"role_id": role["id"], "seq": baseline + 1, "sockets": 2}))


asyncio.run(main())
