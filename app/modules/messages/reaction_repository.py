"""Own transactional desired-state reaction changes and absolute-state reads.

The unique message/user/emoji key prevents duplicate memberships. A real channel
and server guard serializes mutations with terminal purges. Updating the message's
independent reaction revision serializes reaction changes with message deletion.
No publication or personalized recipient state belongs in this adapter.
"""

import asyncio
from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

from pymongo import AsyncMongoClient, ReadPreference, ReturnDocument
from pymongo.asynchronous.client_session import AsyncClientSession
from pymongo.asynchronous.database import AsyncDatabase
from pymongo.errors import DuplicateKeyError, OperationFailure, PyMongoError
from pymongo.read_concern import ReadConcern
from pymongo.write_concern import WriteConcern

from app.modules.messages.exceptions import MessageNotFoundError
from app.modules.messages.reaction_schemas import ReactionCommand, ReactionState
from app.modules.messages.reaction_service import ReactionUnavailable
from app.modules.messages.server_deletion_repository import ServerDeletionRepository
from app.modules.messages.stream_guard import guard_channel_stream


class ReactionRepository:
    """Use short primary snapshot transactions and at most five conflict attempts."""

    def __init__(self, database: AsyncDatabase, client: AsyncMongoClient) -> None:
        self._database = database
        self._client = client
        self._servers = ServerDeletionRepository(database, client)

    async def mutate(
        self, command: ReactionCommand, user_id: UUID, server_id: UUID
    ) -> ReactionState:
        """Retry conflicts, never turn an unconfirmed commit into a second toggle.

        A retry requests the same presence. If commit outcome is uncertain, the
        caller receives unavailable and may retry that state before its opposite.
        """
        try:
            async with asyncio.timeout(8):
                for attempt in range(5):
                    try:
                        return await self._transaction(command, user_id, server_id)
                    except (DuplicateKeyError, OperationFailure) as exc:
                        if not isinstance(exc, DuplicateKeyError) and not exc.has_error_label(
                            "TransientTransactionError"
                        ):
                            raise
                        if attempt == 4:
                            raise
                        await asyncio.sleep(0.05 * (attempt + 1))
        except (PyMongoError, TimeoutError) as exc:
            raise ReactionUnavailable("Reaction storage is unavailable") from exc

    async def _transaction(
        self, command: ReactionCommand, user_id: UUID, server_id: UUID
    ) -> ReactionState:
        """Commit reaction membership and revision under both lifecycle write fences.

        Even a no-op retry reads current count and presence in this snapshot, so
        its republished state cannot pair a stale count with a newer revision.
        """
        async with (
            self._client.start_session() as session,
            await session.start_transaction(
                read_concern=ReadConcern("snapshot"),
                write_concern=WriteConcern("majority"),
                read_preference=ReadPreference.PRIMARY,
                max_commit_time_ms=3000,
            ),
        ):
            previous, actual_server = await guard_channel_stream(
                self._database, session, command.channel_id
            )
            if actual_server != server_id:
                raise MessageNotFoundError("Message not found")
            await self._servers.touch(session, server_id, datetime.now(UTC))
            scope = {
                "_id": command.message_id,
                "channel_id": command.channel_id,
                "server_id": server_id,
                "deleted_at": None,
            }
            message = await self._database.messages.find_one(scope, session=session)
            if message is None:
                raise MessageNotFoundError("Message not found")
            changed = await self._set_presence(command, user_id, server_id, session)
            if changed:
                message = await self._database.messages.find_one_and_update(
                    scope,
                    {"$inc": {"reactions_revision": 1}},
                    return_document=ReturnDocument.AFTER,
                    session=session,
                )
            await self._database.channel_streams.update_one(
                {"_id": command.channel_id},
                {"$set": {"last_message_at": previous}},
                session=session,
            )
            result = await self._state(command, user_id, message, session)
        return result

    async def _state(
        self,
        command: ReactionCommand,
        user_id: UUID,
        message: dict[str, Any],
        session: AsyncClientSession,
    ) -> ReactionState:
        """Read count and actor presence at exactly the mutation's snapshot revision."""
        count = await self._database.message_reactions.count_documents(
            {"message_id": command.message_id, "emoji_key": command.emoji.value},
            session=session,
        )
        return ReactionState(
            channel_id=command.channel_id,
            message_id=command.message_id,
            sequence=message["sequence"],
            emoji=command.emoji,
            count=count,
            user_id=user_id,
            reacted_by_user=command.type == "add_reaction",
            reactions_revision=message.get("reactions_revision", 0),
        )

    async def _set_presence(
        self,
        command: ReactionCommand,
        user_id: UUID,
        server_id: UUID,
        session: AsyncClientSession,
    ) -> bool:
        """Apply the desired membership without changing metadata on a replay."""
        key = {
            "message_id": command.message_id,
            "user_id": user_id,
            "emoji_key": command.emoji.value,
        }
        if command.type == "remove_reaction":
            result = await self._database.message_reactions.delete_one(key, session=session)
            return result.deleted_count == 1
        result = await self._database.message_reactions.update_one(
            key,
            {
                "$setOnInsert": {
                    "_id": uuid4(),
                    "server_id": server_id,
                    "channel_id": command.channel_id,
                    "created_at": datetime.now(UTC),
                }
            },
            upsert=True,
            session=session,
        )
        return result.upserted_id is not None
