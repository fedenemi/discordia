"""Define the realtime fan-out boundary and its process-local implementation.

The adapter distributes transient events; it is deliberately not message history.
Text recovery reads MongoDB sequences; voice instead rejoins and negotiates afresh.
External broker implementations live under :mod:`app.integrations`.
"""

import asyncio
from collections.abc import AsyncIterator
from typing import Protocol
from uuid import UUID


class FanoutAdapter(Protocol):
    """Distribute transient realtime events to every subscribed service process.

    Implementations may deliver duplicates or lose a transient live event during an
    outage. Text callers recover persisted sequences from MongoDB; voice callers
    expire presence and require a new join. The adapter owns neither recovery rule.
    """

    async def start(self) -> None:
        """Acquire resources that readiness promises are usable.

        Startup must finish before the process advertises readiness; otherwise a
        client could subscribe successfully while cross-process delivery is absent.
        The application lifespan owns the corresponding :meth:`close` call.
        """
        ...

    async def publish(self, channel_id: UUID, message_json: str) -> None:
        """Attempt live distribution of a channel event without a durability guarantee.

        Success confirms broker publication, not a recipient socket write. Text keeps
        its earlier persistence acknowledgement on failure; voice withdraws admission
        rather than pretending negotiation can continue through an unavailable broker.
        """
        ...

    async def prepare_subscription(self, channel_id: UUID) -> None:
        """Make the process capable of receiving the channel before admission.

        This ordering closes the gap where history could be queried before the broker
        binding exists. Implementations must either finish the binding or raise without
        leaving the manager with a usable-looking local subscription.
        """
        ...

    async def subscribe(self, channel_id: UUID) -> AsyncIterator[str]:
        """Yield transient events received for one prepared channel.

        The iterator belongs to one process-level listener, not one WebSocket. Delivery
        may be duplicated or interrupted. Text consumers recover history by sequence;
        voice consumers use temporary peer identities and never replay old signals.
        """
        ...

    async def release_subscription(self, channel_id: UUID) -> None:
        """Release a channel after its final local subscriber leaves.

        Cleanup is explicit because cancellation can occur before an async generator
        enters its ``finally`` block. A failure must remain retryable; silently losing
        the resource handle can leak a broker queue or make a later subscribe reuse it.
        """
        ...

    async def is_ready(self) -> bool:
        """Report whether new live-delivery work can currently be accepted.

        This is a readiness signal only. It does not make persisted messaging data
        unhealthy and does not guarantee that a later publish cannot race a broker
        failure.
        """
        ...

    async def close(self) -> None:
        """Release all process-owned delivery resources during lifespan shutdown.

        The connection manager stops listener tasks first so an implementation does
        not close channels while application code is still consuming them.
        """
        ...


class FanoutPublishError(RuntimeError):
    """Separate a live-delivery failure from durable message acceptance.

    The WebSocket boundary uses this distinction to keep the persistence
    acknowledgement and tell the client to recover missed live delivery by sequence.
    """


class FanoutSubscriptionError(RuntimeError):
    """Reject admission when the process cannot establish live channel delivery.

    Admitting the socket without a working binding would create an invisible gap
    between history replay and future events, so this error fails subscription closed.
    """


class MemoryFanoutAdapter:
    """Provide the same fan-out contract without an external broker.

    This adapter deliberately models only process-local copies. It is suitable for
    unit tests and standalone development, but it cannot demonstrate multi-instance
    delivery, broker confirmations, or broker resource lifecycle behavior.
    """

    def __init__(self) -> None:
        self._queues: dict[UUID, list[asyncio.Queue[str]]] = {}

    async def start(self) -> None:
        """Satisfy the lifecycle contract without acquiring external resources."""

    async def publish(self, channel_id: UUID, message_json: str) -> None:
        """Publish a message to all local subscribers of the channel."""
        if channel_id not in self._queues:
            return

        for queue in self._queues[channel_id]:
            await queue.put(message_json)

    async def prepare_subscription(self, channel_id: UUID) -> None:
        """Require no pre-binding because the iterator creates its local queue."""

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

    async def release_subscription(self, channel_id: UUID) -> None:
        """Leave cleanup to the iterator because no external resource is prepared."""

    async def is_ready(self) -> bool:
        """Remain ready because this implementation has no external dependency."""
        return True

    async def close(self) -> None:
        """Forget local queues after the manager has stopped their listeners.

        Clearing queues does not preserve pending events; that matches the transient
        semantics of the production adapter rather than pretending to be history.
        """
        self._queues.clear()
