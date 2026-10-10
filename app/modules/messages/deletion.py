"""Application handlers for versioned channel and server deletion events."""

import logging
from collections.abc import Awaitable, Callable
from uuid import UUID, uuid4

from app.modules.messages.exceptions import (
    ChannelDeletionContractError,
    ServerStreamFencedError,
)
from app.modules.messages.repository import MessageRepository
from app.modules.messages.schemas import (
    ChannelDeletedEventEnvelope,
    ServerDeletedEventEnvelope,
)

logger = logging.getLogger(__name__)

PURGE_BATCH_SIZE = 500


class ChannelDeletionHandler:
    """Coordinate durable stream fencing, batch purging, and acknowledgement generation.

    Adheres to DIS-166 and PLAN 166.md by:
    1. Atomically fencing the channel stream in MongoDB to reject concurrent writes/replays.
    2. Purging messages and message_created outbox events in bounded batches of 500.
    3. Finalizing the purge in a short atomic transaction that transitions the tombstone
       and records the communications.channel_history_deleted.v1 outbox acknowledgement.
    """

    def __init__(self, repository: MessageRepository) -> None:
        self._repository = repository

    async def handle_channel_deletion(self, envelope: ChannelDeletedEventEnvelope) -> None:
        """Process one validated servers.channel_deleted.v1 event envelope."""
        channel_id = envelope.payload.channel_id
        server_id = envelope.payload.server_id
        deletion_event_id = envelope.id

        logger.info(
            "Starting channel deletion for channel %s on server %s (event %s)",
            channel_id,
            server_id,
            deletion_event_id,
        )

        try:
            await self.execute_purge(
                channel_id=channel_id,
                server_id=server_id,
                deletion_event_id=deletion_event_id,
            )
        except (ChannelDeletionContractError, ServerStreamFencedError):
            if not await self._repository.server_is_deleted(server_id):
                raise
            logger.info("Server deletion superseded channel deletion for %s", channel_id)
            return

        logger.info(
            "Successfully completed channel deletion and recorded acknowledgement for channel %s",
            channel_id,
        )

    async def execute_purge(
        self,
        channel_id: UUID,
        server_id: UUID,
        deletion_event_id: UUID,
    ) -> None:
        """Direct helper to execute the deletion workflow for known identifiers."""
        # 1. Establish or verify persistent fence
        await self._repository.fence_channel_stream(
            channel_id=channel_id,
            server_id=server_id,
            deletion_event_id=deletion_event_id,
        )

        # 2. Purge messages in bounded batches
        while True:
            purged = await self._repository.purge_channel_messages_batch(
                channel_id=channel_id,
                server_id=server_id,
                batch_size=PURGE_BATCH_SIZE,
            )
            if purged == 0:
                break

        # 3. Purge message_created outbox events in bounded batches
        while True:
            purged = await self._repository.purge_channel_outbox_batch(
                channel_id=channel_id,
                server_id=server_id,
                batch_size=PURGE_BATCH_SIZE,
            )
            if purged == 0:
                break

        # 4. Finalize atomic tombstone update and outbox acknowledgement
        await self._repository.finalize_channel_purge(
            channel_id=channel_id,
            server_id=server_id,
            deletion_event_id=deletion_event_id,
            candidate_purge_event_id=uuid4(),
        )


class ServerDeletionHandler:
    """Fence a server, purge all Communications state, and stage one owner receipt."""

    def __init__(self, repository: MessageRepository) -> None:
        self._repository = repository

    async def handle_server_deletion(self, envelope: ServerDeletedEventEnvelope) -> None:
        """Process one validated servers.server_deleted.v1 event envelope."""
        await self.execute_purge(
            server_id=envelope.payload.server_id,
            deletion_event_id=envelope.id,
        )

    async def execute_purge(self, server_id: UUID, deletion_event_id: UUID) -> None:
        """Resume the bounded server purge from its durable terminal fence."""
        await self._repository.fence_server_stream(server_id, deletion_event_id)
        await self._purge_batches(self._repository.purge_server_messages_batch, server_id)
        await self._purge_batches(self._repository.purge_server_outbox_batch, server_id)
        await self._purge_batches(self._repository.purge_server_channel_streams_batch, server_id)
        await self._repository.finalize_server_purge(
            server_id=server_id,
            deletion_event_id=deletion_event_id,
            candidate_purge_event_id=uuid4(),
        )

    @staticmethod
    async def _purge_batches(purge: Callable[..., Awaitable[int]], server_id: UUID) -> None:
        while await purge(server_id=server_id, batch_size=PURGE_BATCH_SIZE):
            pass


class DeletionEventHandler:
    """Dispatch validated deletion events to their focused application handlers."""

    def __init__(self, repository: MessageRepository) -> None:
        self.channel = ChannelDeletionHandler(repository)
        self.server = ServerDeletionHandler(repository)

    async def handle_channel_deletion(self, envelope: ChannelDeletedEventEnvelope) -> None:
        """Delegate a channel deletion without exposing persistence to transport."""
        await self.channel.handle_channel_deletion(envelope)

    async def handle_server_deletion(self, envelope: ServerDeletedEventEnvelope) -> None:
        """Delegate a server deletion without exposing persistence to transport."""
        await self.server.handle_server_deletion(envelope)
