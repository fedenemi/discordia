"""Application service for channel text messages and history."""

from typing import Any
from uuid import UUID

from pymongo import AsyncMongoClient
from pymongo.asynchronous.database import AsyncDatabase

from app.modules.messages.exceptions import MessageValidationError
from app.modules.messages.repository import MessageRepository
from app.modules.messages.schemas import (
    ChannelHistoryResponse,
    MessageResult,
    SendMessageCommand,
)


class MessageService:
    """Handle atomic message validation and delegate persistence to repository."""

    def __init__(
        self,
        repository: MessageRepository | None = None,
        database: AsyncDatabase[dict[str, Any]] | None = None,
        client: AsyncMongoClient[dict[str, Any]] | None = None,
    ) -> None:
        if repository is not None:
            self._repository = repository
        elif database is not None:
            self._repository = MessageRepository(database=database, client=client)
        else:
            raise ValueError("Either repository or database must be provided to MessageService")

        # Retain backward-compatible references for application state assertions
        self._database = getattr(self._repository, "_database", database)
        self._client = getattr(self._repository, "_client", client)

    async def persist_channel_message(self, command: SendMessageCommand) -> MessageResult:
        """Persist a validated channel message within an atomic repository transaction."""
        return await self._repository.save_message(command)

    async def get_channel_history(
        self,
        channel_id: UUID,
        *,
        before: int | None = None,
        limit: int = 50,
    ) -> ChannelHistoryResponse:
        """Retrieve chronological channel messages with cursor pagination.

        Validates pagination constraints and delegates fetch to repository.
        """
        if limit < 1 or limit > 100:
            raise MessageValidationError("limit must be between 1 and 100")
        if before is not None and before < 1:
            raise MessageValidationError("before cursor must be greater than or equal to 1")

        return await self._repository.get_channel_history(channel_id, before=before, limit=limit)

    async def get_channel_messages_after(
        self,
        channel_id: UUID,
        *,
        after: int,
        limit: int = 100,
    ) -> list[MessageResult]:
        """Retrieve chronological channel messages strictly after a sequence cursor.

        Used to recover missed messages after WebSocket reconnection without gaps.
        """
        if limit < 1 or limit > 100:
            raise MessageValidationError("limit must be between 1 and 100")
        if after < 1:
            raise MessageValidationError("after cursor must be greater than or equal to 1")

        return await self._repository.get_channel_messages_after(
            channel_id, after=after, limit=limit
        )
