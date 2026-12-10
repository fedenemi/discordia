"""Persist and read server-owned moderation audit entries."""

from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import select, tuple_
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.community.models import Channel, ModerationAuditEntry, Server
from app.modules.community.moderation import ModerationActor
from app.modules.community.moderation_audit import (
    ModerationAuditAnchor,
    ModerationAuditEntryDetails,
)
from app.modules.community.moderation_repository import SqlAlchemyModerationRepository


class SqlAlchemyModerationAuditRepository:
    """Use current moderation authority and a deterministic newest-first keyset."""

    def __init__(self, session: AsyncSession) -> None:
        self._session = session
        self._moderation = SqlAlchemyModerationRepository(session)

    async def find_actor(self, server_id: UUID, user_id: UUID) -> ModerationActor | None:
        """Reuse the exact active owner, administrator, or ban-members observation."""
        return await self._moderation.find_actor(server_id, user_id, active_only=True)

    async def find_cursor(self, server_id: UUID, entry_id: UUID) -> ModerationAuditAnchor | None:
        """Resolve an immutable anchor only after the service authorizes the actor."""
        row = (
            await self._session.execute(
                select(ModerationAuditEntry.id, ModerationAuditEntry.occurred_at).where(
                    ModerationAuditEntry.server_id == server_id,
                    ModerationAuditEntry.id == entry_id,
                )
            )
        ).one_or_none()
        return ModerationAuditAnchor(*row) if row is not None else None

    async def list_entries(
        self,
        server_id: UUID,
        limit: int,
        anchor: ModerationAuditAnchor | None,
    ) -> list[ModerationAuditEntryDetails]:
        """Read at most one page plus lookahead in timestamp and UUID order."""
        statement = select(ModerationAuditEntry).where(ModerationAuditEntry.server_id == server_id)
        if anchor is not None:
            statement = statement.where(
                tuple_(ModerationAuditEntry.occurred_at, ModerationAuditEntry.id)
                < tuple_(anchor.occurred_at, anchor.id)
            )
        rows = await self._session.scalars(
            statement.order_by(
                ModerationAuditEntry.occurred_at.desc(), ModerationAuditEntry.id.desc()
            ).limit(limit + 1)
        )
        return [_details(row) for row in rows]


async def record_moderator_message_deletion(
    session: AsyncSession,
    *,
    source_event_id: UUID,
    server_id: UUID,
    channel_id: UUID,
    message_id: UUID,
    actor_user_id: UUID,
    target_user_id: UUID,
    occurred_at: datetime,
) -> bool:
    """Insert one exact Communications event or validate its committed duplicate.

    PostgreSQL's unique source-event constraint serializes concurrent deliveries.
    A duplicate with changed facts is rejected instead of silently accepting a
    corrupted event identity. Terminal or unknown servers cannot regain audit rows.
    """
    if actor_user_id == target_user_id:
        raise ValueError("Moderator deletion event cannot represent self-deletion")
    server_exists = await session.scalar(
        select(Server.id).where(Server.id == server_id, Server.deleted_at.is_(None))
    )
    if server_exists is None:
        raise ValueError("Moderator deletion event references an unavailable server")
    known_channel_server_id = await session.scalar(
        select(Channel.server_id).where(Channel.id == channel_id)
    )
    if known_channel_server_id is not None and known_channel_server_id != server_id:
        raise ValueError("Moderator deletion event references a foreign server channel")

    values = {
        "id": uuid4(),
        "server_id": server_id,
        "action": "message_deleted_by_moderator",
        "actor_user_id": actor_user_id,
        "target_user_id": target_user_id,
        "occurred_at": occurred_at,
        "channel_id": channel_id,
        "message_id": message_id,
        "source_event_id": source_event_id,
    }
    inserted = await session.scalar(
        insert(ModerationAuditEntry)
        .values(**values)
        .on_conflict_do_nothing(constraint="uq_moderation_audit_entries_source_event_id")
        .returning(ModerationAuditEntry.id)
    )
    if inserted is not None:
        return True

    existing = await session.scalar(
        select(ModerationAuditEntry).where(ModerationAuditEntry.source_event_id == source_event_id)
    )
    expected = {key: value for key, value in values.items() if key != "id"}
    if existing is None or any(getattr(existing, key) != value for key, value in expected.items()):
        raise ValueError("Moderator deletion event identity conflicts with retained audit")
    return False


def _details(entry: ModerationAuditEntry) -> ModerationAuditEntryDetails:
    """Detach the strict public projection from transport-only deduplication state."""
    return ModerationAuditEntryDetails(
        id=entry.id,
        action=entry.action,
        actor_user_id=entry.actor_user_id,
        target_user_id=entry.target_user_id,
        occurred_at=entry.occurred_at,
        channel_id=entry.channel_id,
        message_id=entry.message_id,
    )
