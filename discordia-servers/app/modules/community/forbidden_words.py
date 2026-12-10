"""Own the server's forbidden-word policy and atomic versioned replacement.

Authorization is checked within the same snapshot as a read and after the
server fence for writes. The fence orders changes with membership, grants and
server deletion; a stale revision never authorizes an otherwise identical save.
"""

import unicodedata
from typing import Annotated
from uuid import UUID

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, StrictStr, field_validator
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.action_log import log_action
from app.db.transactions import read_only_repeatable_read
from app.modules.community import repository
from app.modules.community.live_events import record_live_event, server_permission_audience
from app.modules.community.member_read_schemas import MemberReadVersion
from app.modules.community.models import ForbiddenWord, Server
from app.modules.community.ordering_repository import lock_active_server


class ForbiddenWordsRequest(BaseModel):
    """Accept a bounded complete replacement and its previously observed revision."""

    model_config = ConfigDict(extra="forbid")
    words: Annotated[list[StrictStr], Field(max_length=500)]
    forbidden_words_version: MemberReadVersion

    @field_validator("words")
    @classmethod
    def normalize_words(cls, words: list[str]) -> list[str]:
        """Canonicalize case and Unicode while retaining accents and rejecting phrases."""
        normalized = set()
        for raw in words:
            if len(raw) > 128 or any(unicodedata.category(c).startswith("C") for c in raw):
                raise ValueError("Word too long")
            word = unicodedata.normalize(
                "NFC", unicodedata.normalize("NFC", raw.strip()).casefold()
            )
            if (
                not word
                or len(word) > 64
                or not all(unicodedata.category(c)[0] in "LNM" for c in word)
                or unicodedata.category(word[0])[0] == "M"
            ):
                raise ValueError("Invalid word")
            normalized.add(word)
        return sorted(normalized)


class ForbiddenWordsResponse(BaseModel):
    server_id: UUID
    words: list[str]
    forbidden_words_version: MemberReadVersion


async def _require_moderator(session: AsyncSession, user_id: UUID, server_id: UUID) -> Server:
    """Check server-wide moderation authority within the caller's transaction.

    Reads use a consistent snapshot and writes hold the server fence. Current
    membership is required even for owners and administrators. Channel overrides
    do not govern this server-wide configuration.
    """
    server = await repository.find_server_for_member(session, user_id, server_id)
    if server is None:
        raise HTTPException(status_code=404, detail="Server not found")
    is_owner, permissions = await repository.get_effective_permissions(session, server_id, user_id)
    if not is_owner and not {"administrator", "manage_messages"}.intersection(permissions):
        raise HTTPException(status_code=403, detail="Missing required permission")
    return server


async def _snapshot(session: AsyncSession, server: Server) -> ForbiddenWordsResponse:
    words = list(
        (
            await session.scalars(
                select(ForbiddenWord.word).where(ForbiddenWord.server_id == server.id)
            )
        ).all()
    )
    return ForbiddenWordsResponse(
        server_id=server.id,
        words=sorted(words),
        forbidden_words_version=str(server.forbidden_words_version),
    )


async def read_words(
    session: AsyncSession, server_id: UUID, user_id: UUID | None
) -> ForbiddenWordsResponse:
    """Read one committed snapshot; the internal caller must authenticate separately."""
    async with read_only_repeatable_read(session):
        if user_id is None:
            server = await session.scalar(
                select(Server).where(
                    Server.id == server_id,
                    Server.suspended_at.is_(None),
                    Server.deleted_at.is_(None),
                )
            )
            if server is None:
                raise HTTPException(status_code=404, detail="Server not found")
        else:
            server = await _require_moderator(session, user_id, server_id)
        return await _snapshot(session, server)


async def save_words(
    session: AsyncSession, server_id: UUID, user_id: UUID, body: ForbiddenWordsRequest
) -> ForbiddenWordsResponse:
    """Replace the list only after current authority and revision have been checked.

    The active server lock serializes this operation with lifecycle and role
    mutations. The version check precedes no-op recognition, and the commit
    makes the complete replacement and its revision visible together.
    """
    server = await lock_active_server(session, server_id)
    if server is None:
        raise HTTPException(status_code=404, detail="Server not found")
    await _require_moderator(session, user_id, server_id)
    if body.forbidden_words_version != str(server.forbidden_words_version):
        raise HTTPException(status_code=409, detail="Forbidden words version conflict")
    current = await _snapshot(session, server)
    changed = current.words != body.words
    if changed:
        if server.forbidden_words_version == 2**63 - 1:
            raise HTTPException(status_code=409, detail="Forbidden words version exhausted")
        await session.execute(delete(ForbiddenWord).where(ForbiddenWord.server_id == server_id))
        session.add_all([ForbiddenWord(server_id=server_id, word=word) for word in body.words])
        server.forbidden_words_version += 1
        await session.flush()
        record_live_event(
            session,
            server,
            server_permission_audience("manage_messages"),
            "server.forbidden_words.changed",
            {"forbidden_words_version": str(server.forbidden_words_version)},
        )
    result = ForbiddenWordsResponse(
        server_id=server_id,
        words=body.words,
        forbidden_words_version=str(server.forbidden_words_version),
    )
    await session.commit()
    if changed:
        log_action("Forbidden words replaced", server_id=server_id, actor_user_id=user_id)
    return result
