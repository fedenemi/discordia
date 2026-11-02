"""Publish committed mutations even when their originating socket has disconnected.

The acknowledgement describes persistence, while delivery_unavailable describes
transient fan-out. Neither socket failure nor broker failure rolls back MongoDB.
"""

from typing import Any
from uuid import UUID

from fastapi import WebSocket, WebSocketDisconnect

from app.modules.realtime.adapter import FanoutPublishError
from app.modules.realtime.manager import ConnectionManager
from app.modules.realtime.schemas import ErrorEvent


async def _acknowledge_and_publish(
    websocket: WebSocket,
    channel_id: UUID,
    acknowledgement: dict[str, Any],
    event_json: str,
    delivery_error: str,
    manager: ConnectionManager,
    request_id: UUID | None = None,
) -> None:
    """Attempt fan-out after persistence even if the author's socket has closed.

    A failed acknowledgement cannot undo the database commit and must not prevent
    other subscribers from seeing it. Preserve acknowledgement-before-publication
    order for a connected author, then let a disconnected socket leave the handler
    after the publication attempt so normal connection cleanup still runs.
    """
    disconnected = False
    try:
        await manager.send_json(websocket, acknowledgement)
    except (WebSocketDisconnect, RuntimeError):
        disconnected = True

    try:
        await manager.adapter.publish(channel_id, event_json)
    except FanoutPublishError:
        if not disconnected:
            err = ErrorEvent(code="delivery_unavailable", message=delivery_error)
            try:
                await manager.send_json(
                    websocket,
                    {
                        **err.model_dump(mode="json"),
                        **({"request_id": str(request_id)} if request_id is not None else {}),
                    },
                )
            except (WebSocketDisconnect, RuntimeError):
                disconnected = True

    if disconnected:
        raise WebSocketDisconnect(code=1006)
