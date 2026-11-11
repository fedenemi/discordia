"""Define the append-only moderation audit read policy and opaque cursor contract."""

import base64
from dataclasses import dataclass
from datetime import datetime
from typing import Literal, Protocol
from uuid import UUID

from app.modules.community.moderation import ModerationActor

type ModerationAuditAction = Literal[
    "member_muted",
    "member_mute_revoked",
    "user_banned",
    "user_ban_revoked",
    "message_deleted_by_moderator",
]


class ModerationAuditUnavailableError(Exception):
    """Conceal an absent, suspended, or inaccessible server."""


class ModerationAuditPermissionDeniedError(Exception):
    """Reject a current member without moderation authority."""


class InvalidModerationAuditCursorError(Exception):
    """Reject a malformed, missing, or foreign-server audit anchor."""


@dataclass(frozen=True, slots=True)
class ModerationAuditEntryDetails:
    """Expose only stable identities and resource references approved for clients."""

    id: UUID
    action: ModerationAuditAction
    actor_user_id: UUID
    target_user_id: UUID
    occurred_at: datetime
    channel_id: UUID | None
    message_id: UUID | None


@dataclass(frozen=True, slots=True)
class ModerationAuditAnchor:
    """Carry the retained keyset position resolved inside one server."""

    id: UUID
    occurred_at: datetime


class ModerationAuditRepository(Protocol):
    """Describe current authority and bounded append-only audit reads."""

    async def find_actor(self, server_id: UUID, user_id: UUID) -> ModerationActor | None: ...

    async def find_cursor(
        self, server_id: UUID, entry_id: UUID
    ) -> ModerationAuditAnchor | None: ...

    async def list_entries(
        self,
        server_id: UUID,
        limit: int,
        anchor: ModerationAuditAnchor | None,
    ) -> list[ModerationAuditEntryDetails]: ...


class ModerationAuditService:
    """Authorize every page before resolving its server-scoped cursor."""

    def __init__(self, repository: ModerationAuditRepository) -> None:
        self._repository = repository

    async def list_entries(
        self,
        server_id: UUID,
        actor_user_id: UUID,
        *,
        limit: int,
        cursor: str | None,
    ) -> tuple[list[ModerationAuditEntryDetails], str | None]:
        """Return one newest-first current observation without granting a read lease."""
        actor = await self._repository.find_actor(server_id, actor_user_id)
        if actor is None:
            raise ModerationAuditUnavailableError
        if not actor.can_moderate:
            raise ModerationAuditPermissionDeniedError

        anchor = None
        if cursor is not None:
            entry_id = decode_moderation_audit_cursor(cursor)
            anchor = await self._repository.find_cursor(server_id, entry_id)
            if anchor is None:
                raise InvalidModerationAuditCursorError

        rows = await self._repository.list_entries(server_id, limit, anchor)
        page = rows[:limit]
        next_cursor = (
            encode_moderation_audit_cursor(page[-1].id) if len(rows) > limit and page else None
        )
        return page, next_cursor


def encode_moderation_audit_cursor(entry_id: UUID) -> str:
    """Encode only the stable entry identity; Servers resolves its scoped position."""
    return base64.urlsafe_b64encode(entry_id.bytes).rstrip(b"=").decode("ascii")


def decode_moderation_audit_cursor(value: str) -> UUID:
    """Accept only the canonical unpadded Base64URL representation of one UUID."""
    try:
        if len(value) != 22:
            raise ValueError
        raw = base64.b64decode(value + "==", altchars=b"-_", validate=True)
        if base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii") != value:
            raise ValueError
        return UUID(bytes=raw)
    except (ValueError, TypeError):
        raise InvalidModerationAuditCursorError from None
