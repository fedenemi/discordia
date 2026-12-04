"""Own each server's bounded custom emoji catalog and its management authority.

Servers stores an emoji's immutable name and image reference; Communications
stores message text and reaction memberships that refer to an emoji by ID and
name. Deleting an emoji therefore removes it from this catalog only: historical
messages and reactions keep their stored references, while new reactions are
rejected by the internal decision below and clients stop offering the emoji.

Uploads follow the settings media sequence. A precheck transaction holds the
active-server fence while it checks authority, capacity and name uniqueness,
then rolls back so no database transaction spans provider I/O. The image is
uploaded to immutable storage, and the final transaction reacquires the fence
and repeats every check before inserting. Invalid files, missing authority, a
full catalog and duplicate names are rejected before any upload, so the common
rejections never persist a file. A competing upload that wins between the two
transactions can still leave one unreferenced immutable object; it is never
retried or compensated, matching the existing server-media policy.
"""

from dataclasses import dataclass
from datetime import datetime
from uuid import UUID

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.action_log import log_action
from app.db.transactions import read_only_repeatable_read
from app.integrations.object_storage import (
    ServerIconStorage,
    ServerIconStorageUnavailableError,
    ValidatedServerIcon,
)
from app.modules.community import repository
from app.modules.community.live_events import SERVER_MEMBERS, record_live_event
from app.modules.community.models import CustomEmoji, Server
from app.modules.community.ordering_repository import lock_active_server

CUSTOM_EMOJI_CAPACITY = 50
CUSTOM_EMOJI_NAME_PATTERN = r"^[A-Za-z0-9_]{2,32}$"
_MANAGE_EMOJI_PERMISSIONS = frozenset({"administrator", "manage_emojis"})


class CustomEmojiResponse(BaseModel):
    """Expose the immutable fields clients need to render and insert an emoji."""

    model_config = ConfigDict(extra="forbid")

    id: UUID
    name: str
    image_url: str
    created_at: datetime


class CustomEmojiCatalogResponse(BaseModel):
    """List current emojis with the capacity and a presentation-only manage hint.

    ``can_manage`` lets clients hide management controls; every mutation still
    rechecks authority under the server fence.
    """

    model_config = ConfigDict(extra="forbid")

    server_id: UUID
    capacity: int = Field(ge=0)
    can_manage: bool
    emojis: list[CustomEmojiResponse] = Field(max_length=CUSTOM_EMOJI_CAPACITY)


class CustomEmojiDecisionRequest(BaseModel):
    """Ask whether an emoji is currently available in one server."""

    model_config = ConfigDict(extra="forbid")

    server_id: UUID
    emoji_id: UUID


class CustomEmojiDecisionResponse(BaseModel):
    """Return the canonical immutable name of an available emoji."""

    allowed: bool
    emoji_id: UUID
    name: str


@dataclass(frozen=True, slots=True)
class _Authority:
    server: Server
    can_manage: bool


def emoji_response(emoji: CustomEmoji) -> CustomEmojiResponse:
    return CustomEmojiResponse(
        id=emoji.id, name=emoji.name, image_url=emoji.image_url, created_at=emoji.created_at
    )


async def _member_authority(session: AsyncSession, user_id: UUID, server_id: UUID) -> _Authority:
    """Require current membership and compute server-wide emoji management.

    Owners and explicit administrators bypass the ``manage_emojis`` grant, never
    membership. Missing, suspended, deleted and foreign servers share one 404 so
    the catalog cannot be used to discover communities.
    """
    server = await repository.find_server_for_member(session, user_id, server_id)
    if server is None:
        raise HTTPException(status_code=404, detail="Server not found")
    is_owner, permissions = await repository.get_effective_permissions(session, server_id, user_id)
    return _Authority(server, is_owner or bool(permissions & _MANAGE_EMOJI_PERMISSIONS))


async def _current_emojis(session: AsyncSession, server_id: UUID) -> list[CustomEmoji]:
    """Read the bounded catalog in stable name order; capacity bounds its size."""
    statement = (
        select(CustomEmoji)
        .where(CustomEmoji.server_id == server_id)
        .order_by(CustomEmoji.name, CustomEmoji.id)
    )
    return list((await session.scalars(statement)).all())


async def read_catalog(
    session: AsyncSession, user_id: UUID, server_id: UUID
) -> CustomEmojiCatalogResponse:
    """Return one consistent catalog snapshot to any current member."""
    async with read_only_repeatable_read(session):
        authority = await _member_authority(session, user_id, server_id)
        emojis = await _current_emojis(session, server_id)
        return CustomEmojiCatalogResponse(
            server_id=server_id,
            capacity=CUSTOM_EMOJI_CAPACITY,
            can_manage=authority.can_manage,
            emojis=[emoji_response(emoji) for emoji in emojis],
        )


async def _check_upload_admissible(
    session: AsyncSession, user_id: UUID, server_id: UUID, name: str
) -> Server:
    """Lock the server fence and recheck authority, capacity and name uniqueness.

    Authority precedes capacity, which precedes the name check, so a member
    without permission never learns catalog occupancy. The name comparison is
    exact; the database unique constraint backs it if a check is ever skipped.
    """
    server = await lock_active_server(session, server_id)
    if server is None:
        raise HTTPException(status_code=404, detail="Server not found")
    authority = await _member_authority(session, user_id, server_id)
    if not authority.can_manage:
        raise HTTPException(status_code=403, detail="Missing required permission")
    count = await session.scalar(
        select(func.count()).select_from(CustomEmoji).where(CustomEmoji.server_id == server_id)
    )
    if count >= CUSTOM_EMOJI_CAPACITY:
        raise HTTPException(status_code=409, detail="Custom emoji capacity reached")
    taken = await session.scalar(
        select(CustomEmoji.id).where(CustomEmoji.server_id == server_id, CustomEmoji.name == name)
    )
    if taken is not None:
        raise HTTPException(status_code=409, detail="Custom emoji name already exists")
    return server


async def create_emoji(
    session: AsyncSession,
    user_id: UUID,
    server_id: UUID,
    name: str,
    image: ValidatedServerIcon,
    storage: ServerIconStorage | None,
) -> CustomEmojiResponse:
    """Precheck, upload outside a transaction, then recheck and insert atomically.

    No precheck fact authorizes the final insert; the final transaction repeats
    every check under the server fence. Storage failures propagate to the router,
    which maps them to safe 502/503 responses without retrying.
    """
    await _check_upload_admissible(session, user_id, server_id, name)
    await session.rollback()
    if storage is None:
        raise ServerIconStorageUnavailableError("Custom emoji storage is unavailable")
    image_url = await storage.upload(image)
    server = await _check_upload_admissible(session, user_id, server_id, name)
    emoji = CustomEmoji(server_id=server_id, name=name, image_url=image_url, created_by=user_id)
    session.add(emoji)
    await session.flush()
    await session.refresh(emoji)
    result = emoji_response(emoji)
    record_live_event(session, server, SERVER_MEMBERS, "server.emojis.changed", {})
    await session.commit()
    log_action(
        "Custom emoji created", server_id=server_id, emoji_id=result.id, actor_user_id=user_id
    )
    return result


async def delete_emoji(
    session: AsyncSession, user_id: UUID, server_id: UUID, emoji_id: UUID
) -> None:
    """Remove one emoji from the catalog under the server fence.

    Message tokens and stored reactions are owned by Communications and are not
    changed. The immutable image object is retained so cached clients do not
    break; only new use is prevented.
    """
    server = await lock_active_server(session, server_id)
    if server is None:
        raise HTTPException(status_code=404, detail="Server not found")
    authority = await _member_authority(session, user_id, server_id)
    if not authority.can_manage:
        raise HTTPException(status_code=403, detail="Missing required permission")
    emoji = await session.scalar(
        select(CustomEmoji).where(CustomEmoji.server_id == server_id, CustomEmoji.id == emoji_id)
    )
    if emoji is None:
        raise HTTPException(status_code=404, detail="Custom emoji not found")
    await session.delete(emoji)
    record_live_event(session, server, SERVER_MEMBERS, "server.emojis.changed", {})
    await session.commit()
    log_action(
        "Custom emoji deleted", server_id=server_id, emoji_id=emoji_id, actor_user_id=user_id
    )


async def emoji_decision(
    session: AsyncSession, request: CustomEmojiDecisionRequest
) -> CustomEmojiDecisionResponse | None:
    """Report whether an emoji currently belongs to an active server.

    Communications asks this after its ``add_reactions`` channel decision has
    identified the server; this read authorizes nothing about the actor. The
    answer is a query snapshot, not a lease: a deletion committed immediately
    afterwards does not revoke a reaction stored in the meantime.
    """
    async with read_only_repeatable_read(session):
        row = (
            await session.execute(
                select(CustomEmoji.id, CustomEmoji.name)
                .join(Server, Server.id == CustomEmoji.server_id)
                .where(
                    CustomEmoji.id == request.emoji_id,
                    CustomEmoji.server_id == request.server_id,
                    Server.suspended_at.is_(None),
                    Server.deleted_at.is_(None),
                )
            )
        ).one_or_none()
    if row is None:
        return None
    return CustomEmojiDecisionResponse(allowed=True, emoji_id=row.id, name=row.name)
