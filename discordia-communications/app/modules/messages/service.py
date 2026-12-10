"""Application service for channel text messages and history."""

import logging
from typing import Any
from uuid import UUID

from pymongo import AsyncMongoClient
from pymongo.asynchronous.database import AsyncDatabase

from app.integrations.channel_access import ChannelAccessVerifier
from app.modules.messages.exceptions import (
    MessageAccessDeniedError,
    MessageNotFoundError,
    MessageValidationError,
)
from app.modules.messages.forbidden_words import (
    ForbiddenWordError,
    ForbiddenWordsProvider,
    MessageFilterUnavailable,
    contains_forbidden_word,
)
from app.modules.messages.mentions import (
    ChannelMentionDecisionsProvider,
    MentionRecipient,
    MentionsUnavailableError,
    extract_mention_targets,
)
from app.modules.messages.repository import MessageRepository
from app.modules.messages.schemas import (
    MAX_SIGNED_INT64,
    ChannelHistoryResponse,
    DeleteMessageCommand,
    EditMessageCommand,
    MessageMentionResult,
    MessageReportTargetDecisionResponse,
    MessageResult,
    SendMessageCommand,
)

logger = logging.getLogger(__name__)


class MessageService:
    """Expose message persistence and recovery without leaking MongoDB to transports.

    The WebSocket and HTTP routers depend on this application boundary for pagination
    validation and ordered durable results. Transactional sequence allocation,
    idempotency, outbox writes, and majority-read details remain in the repository.
    """

    def __init__(
        self,
        repository: MessageRepository | None = None,
        database: AsyncDatabase[dict[str, Any]] | None = None,
        client: AsyncMongoClient[dict[str, Any]] | None = None,
        forbidden_words: ForbiddenWordsProvider | None = None,
        mentions_provider: ChannelMentionDecisionsProvider | None = None,
    ) -> None:
        if repository is not None:
            self._repository = repository
        elif database is not None:
            self._repository = MessageRepository(database=database, client=client)
        else:
            raise ValueError("Either repository or database must be provided to MessageService")

        self._forbidden_words = forbidden_words
        self._mentions_provider = mentions_provider

        # Retain backward-compatible references for application state assertions
        self._database = getattr(self._repository, "_database", database)
        self._client = getattr(self._repository, "_client", client)

    async def resolve_mentions(
        self,
        user_id: UUID,
        server_id: UUID,
        channel_id: UUID,
        content: str,
    ) -> tuple[list[MessageMentionResult], list[MentionRecipient]]:
        """Extract mention tokens, call Servers authority, and return allowed mentions.

        If the content has no mention tokens, returns ([], []).
        If targets exist:
        - Raises MentionLimitExceededError if distinct targets exceed 20.
        - Raises MentionsDeniedError if Servers returns 404 {"allowed": false}.
        - Raises MentionsUnavailableError if Servers is unreachable or returns invalid response.
        - Returns only allowed decisions and the distinct source recipient memberships.
        """
        targets = extract_mention_targets(content)
        if not targets:
            return [], []

        if self._mentions_provider is None:
            raise MentionsUnavailableError("Channel mentions temporarily unavailable")

        result = await self._mentions_provider.get_mention_decisions(
            user_id, server_id, channel_id, targets
        )

        allowed_mentions = [
            MessageMentionResult(kind=t.kind, target_id=t.target_id)
            for t in result.targets
            if t.decision == "allowed"
        ]
        return allowed_mentions, result.recipients

    async def find_send_retry(self, command: SendMessageCommand) -> MessageResult | None:
        """Recognize committed retries before consulting a potentially newer list."""
        return await self._repository.find_send_retry(command)

    async def check_message_filter(self, server_id: UUID, content: str) -> None:
        """Check one current Servers snapshot; no list or matched word is exposed."""
        if self._forbidden_words is None:
            raise MessageFilterUnavailable("Message filter unavailable")
        words = await self._forbidden_words.get_words(server_id)
        if contains_forbidden_word(content, words):
            raise ForbiddenWordError("Message contains a forbidden word")

    async def edit_target_server(self, command: EditMessageCommand) -> UUID:
        """Derive scope from stored ownership, never from the editing client."""
        author_id, server_id = await self._repository.get_delete_target(
            command.channel_id, command.message_id
        )
        if author_id != command.author_id:
            raise MessageNotFoundError("Message not found")
        return server_id

    async def persist_channel_message(self, command: SendMessageCommand) -> MessageResult:
        """Return the durable message result produced by one atomic send operation.

        Live distribution deliberately happens after this method returns so a broker
        outage cannot make the router lie about whether MongoDB accepted the message.
        """
        result = await self._repository.save_message(command)
        logger.info(
            "Message %s stored in channel %s (sequence %s)",
            result.id,
            result.channel_id,
            result.sequence,
        )
        return result

    async def edit_message(self, command: EditMessageCommand) -> MessageResult:
        """Persist an author's text edit before any live delivery is attempted.

        The repository owns the author predicate and atomic revision increment so a
        second connection cannot overwrite a newer result with an old read. This
        returns the committed state for the sender acknowledgement and fan-out.
        """
        result = await self._repository.edit_message(command)
        logger.info(
            "Message %s edited in channel %s (revision %s)",
            result.id,
            result.channel_id,
            result.revision,
        )
        return result

    async def delete_message(
        self, command: DeleteMessageCommand, access_verifier: ChannelAccessVerifier
    ) -> MessageResult:
        """Authorize a current channel member and persist one content-free tombstone.

        The Gateway-bound requester first needs current view access. Only a foreign
        message needs the Servers-owned ``manage_messages`` decision; absent or failed
        decisions cannot grant it. The repository then serializes the mutation with
        channel deletion. A retry returns the same tombstone for another live delivery
        attempt, while publication remains outside this persistence boundary.
        """
        if not await access_verifier.can_view_channel(command.requester_id, command.channel_id):
            raise MessageAccessDeniedError("Access denied to channel")
        author_id, server_id = await self._repository.get_delete_target(
            command.channel_id, command.message_id
        )
        if author_id != command.requester_id and not await access_verifier.can_manage_messages(
            command.requester_id, command.channel_id, server_id
        ):
            raise MessageNotFoundError("Message not found")
        result = await self._repository.delete_message(command)
        logger.info(
            "Message %s deleted in channel %s (revision %s)",
            result.id,
            result.channel_id,
            result.revision,
        )
        return result

    async def get_channel_history(
        self,
        channel_id: UUID,
        *,
        user_id: UUID | None = None,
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

        return await self._repository.get_channel_history(
            channel_id, before=before, limit=limit, user_id=user_id
        )

    async def get_channel_messages_after(
        self,
        channel_id: UUID,
        *,
        after: int,
        through: int | None = None,
        limit: int = 100,
    ) -> list[MessageResult]:
        """Retrieve chronological channel messages strictly after a sequence cursor.

        The service validates that the cursor window is meaningful before delegating
        the majority-read query. When ``through`` is present, callers may page only up
        to the durable high-water captured for this recovery attempt; live arrivals
        after that boundary are the connection manager's responsibility.
        """
        if limit < 1 or limit > 100:
            raise MessageValidationError("limit must be between 1 and 100")
        if after < 1:
            raise MessageValidationError("after cursor must be greater than or equal to 1")
        if through is not None and through < after:
            raise MessageValidationError("through cursor must be greater than or equal to after")

        return await self._repository.get_channel_messages_after(
            channel_id, after=after, through=through, limit=limit
        )

    async def get_channel_recovery_high_water(self, channel_id: UUID) -> int:
        """Return the durable boundary used for the history-to-live handoff.

        This method deliberately exposes a sequence rather than messages. The router
        binds and buffers live delivery first, snapshots this value, and then pages
        history only through it, preventing both a query-to-subscribe gap and an
        endlessly moving recovery target.
        """
        return await self._repository.get_channel_recovery_high_water(channel_id)

    async def has_committed_channel_sequence(
        self,
        server_id: UUID,
        channel_id: UUID,
        sequence: int,
    ) -> bool:
        """Confirm whether the exact requested message exists in the live stream.

        The repository owns the snapshot transaction and scoped MongoDB queries. This
        application boundary keeps transport code from reaching persistence directly
        and rejects values outside the positive Int64 domain before BSON conversion.
        """
        if sequence < 1 or sequence > MAX_SIGNED_INT64:
            raise MessageValidationError("sequence must be a positive signed 64-bit integer")
        return await self._repository.has_committed_channel_sequence(
            server_id,
            channel_id,
            sequence,
        )

    async def read_message_report_target(
        self,
        server_id: UUID,
        channel_id: UUID,
        message_id: UUID,
    ) -> MessageReportTargetDecisionResponse | None:
        """Return content-free metadata only when the exact server message is active."""
        return await self._repository.read_message_report_target(
            server_id,
            channel_id,
            message_id,
        )
