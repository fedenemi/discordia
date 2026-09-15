"""WebSocket connection manager for realtime delivery."""

import asyncio
import logging
from collections import defaultdict
from uuid import UUID

from fastapi import WebSocket, WebSocketDisconnect

from app.modules.realtime.adapter import FanoutAdapter

logger = logging.getLogger(__name__)


class ConnectionManager:
    """Track active WebSocket connections and map them to channel subscriptions."""

    def __init__(self, adapter: FanoutAdapter) -> None:
        self.adapter = adapter
        # Map channel_id -> set of active WebSockets
        self._subscriptions: defaultdict[UUID, set[WebSocket]] = defaultdict(set)
        # Map channel_id -> background listening task
        self._listener_tasks: dict[UUID, asyncio.Task[None]] = {}

    async def subscribe(self, websocket: WebSocket, channel_id: UUID) -> None:
        """Subscribe a websocket to a channel."""
        self._subscriptions[channel_id].add(websocket)

        # Start listening to the fanout adapter for this channel if not already listening
        if channel_id not in self._listener_tasks:
            task = asyncio.create_task(self._listen_to_adapter(channel_id))
            self._listener_tasks[channel_id] = task

    def unsubscribe(self, websocket: WebSocket, channel_id: UUID) -> None:
        """Remove a websocket from a channel subscription."""
        if channel_id in self._subscriptions:
            self._subscriptions[channel_id].discard(websocket)
            if not self._subscriptions[channel_id]:
                del self._subscriptions[channel_id]
                # Cancel the listener task if no more local subscribers
                if channel_id in self._listener_tasks:
                    self._listener_tasks[channel_id].cancel()
                    del self._listener_tasks[channel_id]

    def unsubscribe_all(self, websocket: WebSocket) -> None:
        """Remove a websocket from all subscriptions (e.g. on disconnect)."""
        channels = list(self._subscriptions.keys())
        for channel_id in channels:
            self.unsubscribe(websocket, channel_id)

    async def _listen_to_adapter(self, channel_id: UUID) -> None:
        """Background task that reads from the fanout adapter and broadcasts to local websockets."""
        try:
            async for message_json in self.adapter.subscribe(channel_id):
                websockets = self._subscriptions.get(channel_id, set()).copy()
                for ws in websockets:
                    try:
                        await ws.send_text(message_json)
                    except (WebSocketDisconnect, RuntimeError) as exc:
                        logger.warning(
                            "WebSocket send failed for channel %s, removing subscriber: %s",
                            channel_id,
                            exc,
                        )
                        self.unsubscribe(ws, channel_id)
        except asyncio.CancelledError:
            # Task cancelled when last subscriber leaves
            pass
