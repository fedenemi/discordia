"""Expose the WebSocket boundary for messaging and WebRTC signaling.

The route currently performs only a connection handshake. Authentication,
authorization, message commands, WebRTC signaling, persistence, and fan-out are
intentionally not implemented here. Audio, video, and screen media must travel
directly between peers rather than through this application process.
"""

from fastapi import APIRouter, WebSocket

router = APIRouter(tags=["realtime"])


@router.websocket("/ws")
async def websocket_connection(websocket: WebSocket) -> None:
    """Accept a connection, announce readiness, and wait for client disconnect.

    A future authenticated protocol may carry durable messaging commands and
    ephemeral WebRTC offers, answers, and ICE candidates over this transport.
    """
    await websocket.accept()
    await websocket.send_json({"type": "connected"})

    while True:
        message = await websocket.receive()
        if message["type"] == "websocket.disconnect":
            return
