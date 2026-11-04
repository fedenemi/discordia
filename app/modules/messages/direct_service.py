"""Own participant and author policy for private conversations.

All new sends use this service entry point, where DIS-315 can apply Users'
contact decision. History and author mutations deliberately do not erase prior
contact when blocking is introduced. Persistence owns atomicity and retries.
"""

from typing import Protocol
from uuid import UUID

from app.modules.messages.direct_schemas import (
    DirectConversation,
    DirectConversationPage,
    DirectDelete,
    DirectEdit,
    DirectHistory,
    DirectMessage,
    DirectSend,
)


class DirectError(Exception):
    """Expose only stable neutral codes across HTTP and WebSocket transports."""

    def __init__(self, code: str) -> None:
        self.code = code
        super().__init__(code)


class RecipientDirectory(Protocol):
    """Ask Users for existence without sharing identity persistence or profiles."""

    async def exists(self, user_id: UUID) -> bool: ...


class DirectStore(Protocol):
    """Keep application policy independent of MongoDB and its transaction API."""

    async def send(self, author: UUID, command: DirectSend) -> DirectMessage: ...
    async def replay(self, author: UUID, command: DirectSend) -> DirectMessage | None: ...
    async def conversation(self, conversation_id: UUID) -> DirectConversation | None: ...
    async def with_user(self, user: UUID, other: UUID) -> DirectConversation | None: ...
    async def conversations(
        self, user: UUID, limit: int, cursor: UUID | None
    ) -> DirectConversationPage: ...
    async def history(
        self, conversation_id: UUID, after: int, through: int | None, limit: int
    ) -> DirectHistory: ...
    async def mutate(self, author: UUID, command: DirectEdit | DirectDelete) -> DirectMessage: ...


class DirectService:
    """Authorize private data using trusted identity and immutable participants.

    Resource absence and outsider access have the same error. Author mutations
    repeat the author predicate inside persistence so a transport cannot bypass
    ownership. A directory outage prevents creation of a new conversation but
    does not prevent sending within an already established pair.
    """

    def __init__(self, store: DirectStore, directory: RecipientDirectory) -> None:
        self.store = store
        self.directory = directory

    async def send(self, author: UUID, command: DirectSend) -> DirectMessage:
        """Check Users only before the first message establishes a participant pair.

        A retry remains recoverable during a directory outage. Changed attempt data
        conflicts even when the replacement recipient does not exist. Persistence
        repeats the attempt check transactionally to resolve concurrent first sends.
        Participants never change, so a committed conversation establishes that
        recipient's existence at creation time. It does not prove current account
        status or authorize contact after blocking; DIS-315 owns that decision.
        """
        if author == command.recipient_id:
            raise DirectError("invalid_request")
        existing = await self.store.replay(author, command)
        if existing is not None:
            return existing
        if await self.store.with_user(
            author, command.recipient_id
        ) is None and not await self.directory.exists(command.recipient_id):
            raise DirectError("not_found")
        return await self.store.send(author, command)

    async def require_participant(self, user: UUID, conversation_id: UUID) -> DirectConversation:
        """Mask unknown and foreign conversations with the same neutral result."""
        conversation = await self.store.conversation(conversation_id)
        if conversation is None or user not in conversation.participants:
            raise DirectError("not_found")
        return conversation

    async def with_user(self, user: UUID, other: UUID) -> DirectConversation:
        """Read an existing pair without creating an empty conversation."""
        conversation = await self.store.with_user(user, other)
        if conversation is None:
            raise DirectError("not_found")
        return conversation

    async def history(
        self, user: UUID, conversation_id: UUID, after: int, through: int | None, limit: int
    ) -> DirectHistory:
        """Authorize before reading a bounded page through a fixed durable high-water mark."""
        await self.require_participant(user, conversation_id)
        return await self.store.history(conversation_id, after, through, limit)

    async def mutate(self, user: UUID, command: DirectEdit | DirectDelete) -> DirectMessage:
        """Require membership and delegate the atomic author/active-state predicate."""
        await self.require_participant(user, command.conversation_id)
        return await self.store.mutate(user, command)
