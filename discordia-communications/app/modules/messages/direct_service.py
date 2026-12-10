"""Own participant, contact, and author policy for private conversations.

Every new send asks Users for the current directed-contact decision. History and
author mutations deliberately preserve prior contact after a block. Persistence
owns message atomicity, idempotency, and transaction retries.
"""

import logging
from typing import Protocol
from uuid import UUID

from app.modules.messages.direct_schemas import (
    DirectActivityPage,
    DirectConversation,
    DirectConversationPage,
    DirectDelete,
    DirectEdit,
    DirectHistory,
    DirectMessage,
    DirectSend,
)
from app.modules.messages.exceptions import MessageValidationError

logger = logging.getLogger(__name__)


class DirectError(Exception):
    """Expose only stable neutral codes across HTTP and WebSocket transports."""

    def __init__(self, code: str) -> None:
        self.code = code
        super().__init__(code)


class UserContactProvider(Protocol):
    """Consume only Users' minimal existence and private-contact decisions."""

    async def exists(self, user_id: UUID) -> bool: ...

    async def allows_contact(self, initiator_user_id: UUID, recipient_user_id: UUID) -> bool: ...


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

    async def recent_activity(
        self, user: UUID, limit: int, cursor: UUID | None
    ) -> DirectActivityPage: ...


class DirectService:
    """Authorize private data using trusted identity and immutable participants.

    Resource absence and outsider access have the same error. Author mutations
    repeat the author predicate inside persistence so a transport cannot bypass
    ownership. A Users policy outage prevents every new send, including one in
    an established pair, without hiding or removing committed history.
    """

    def __init__(self, store: DirectStore, users: UserContactProvider) -> None:
        self.store = store
        self.users = users

    async def recent_activity(
        self, user: UUID, limit: int, cursor: UUID | None
    ) -> DirectActivityPage:
        """Read received metadata without enumerating or creating conversations.

        The store binds both rows and cursor to this trusted recipient. Existing
        committed history remains readable after contact is blocked; reading does
        not make a new contact decision, mark messages read or recover live events.
        """
        if not 1 <= limit <= 50:
            raise DirectError("invalid_request")
        return await self.store.recent_activity(user, limit, cursor)

    async def send(self, author: UUID, command: DirectSend) -> DirectMessage:
        """Apply the current Users decision before every new durable message.

        A matching committed retry is recovery, not new contact, and remains
        recoverable during a Users outage. Changed attempt data conflicts before
        any policy lookup. A new message fails closed when Users is unavailable and
        uses the same neutral result as an unknown recipient when contact is denied.

        Participants never change, so an established pair still avoids repeating
        the existence lookup. It never bypasses the current contact decision.
        """
        if author == command.recipient_id:
            raise DirectError("invalid_request")
        existing = await self.store.replay(author, command)
        if existing is not None:
            return existing
        if not await self.users.allows_contact(author, command.recipient_id):
            raise DirectError("not_found")
        if await self.store.with_user(
            author, command.recipient_id
        ) is None and not await self.users.exists(command.recipient_id):
            raise DirectError("not_found")
        try:
            message = await self.store.send(author, command)
        except MessageValidationError as exc:
            raise DirectError("invalid_request") from exc
        logger.info(
            "Direct message %s stored in conversation %s", message.id, message.conversation_id
        )
        return message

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
        try:
            message = await self.store.mutate(user, command)
        except MessageValidationError as exc:
            raise DirectError("invalid_request") from exc
        logger.info(
            "Direct message %s changed in conversation %s (revision %s)",
            message.id,
            message.conversation_id,
            message.revision,
        )
        return message
