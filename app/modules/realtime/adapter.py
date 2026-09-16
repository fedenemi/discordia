"""Multi-instance fan-out adapter interface and in-memory implementation."""

import asyncio
from collections.abc import AsyncIterator
from typing import Protocol
from uuid import UUID


class FanoutAdapter(Protocol):
    """Contract for broadcasting and subscribing to realtime channel events."""

    async def publish(self, channel_id: UUID, message_json: str) -> None:
        """Publish a JSON payload to a specific channel's topic."""
        ...

    async def subscribe(self, channel_id: UUID) -> AsyncIterator[str]:
        """Subscribe to a specific channel's topic, yielding JSON payloads."""
        ...


class MemoryFanoutAdapter:
    """In-memory fan-out adapter for standalone development."""

    def __init__(self) -> None:
        self._queues: dict[UUID, list[asyncio.Queue[str]]] = {}

    async def publish(self, channel_id: UUID, message_json: str) -> None:
        """Publish a message to all local subscribers of the channel."""
        if channel_id not in self._queues:
            return

        for queue in self._queues[channel_id]:
            await queue.put(message_json)

    async def subscribe(self, channel_id: UUID) -> AsyncIterator[str]:
        """Subscribe to local messages for the channel."""
        if channel_id not in self._queues:
            self._queues[channel_id] = []

        queue: asyncio.Queue[str] = asyncio.Queue()
        self._queues[channel_id].append(queue)

        try:
            while True:
                yield await queue.get()
        finally:
            if channel_id in self._queues:
                try:
                    self._queues[channel_id].remove(queue)
                    if not self._queues[channel_id]:
                        del self._queues[channel_id]
                except ValueError:
                    pass


def get_fanout_adapter() -> FanoutAdapter:
    """FastAPI dependency provider for the fan-out adapter.

    A real distributed provider (like Redis or RabbitMQ) will be injected here
    during the multi-instance deployment (DIS-134).
    """
    # Use a module-level singleton for the memory adapter so it is shared across requests.
    return _global_memory_adapter


_global_memory_adapter = MemoryFanoutAdapter()
