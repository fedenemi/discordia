"""Authorize consistent settings reads and server-fenced name saves.

Gateway identity and navigation hints never reserve editing authority. Reads
use one snapshot; saves read fresh membership and grants after the shared root
lock, then commit settings and notification intent as one local operation.
"""

from uuid import UUID

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.transactions import read_only_repeatable_read
from app.modules.community import ordering_repository, repository, settings_repository
from app.modules.community.models import Server
from app.modules.community.settings_schemas import ServerSettingsRequest, ServerSettingsResponse

MAX_SETTINGS_VERSION = 2**63 - 1


async def require_settings_administrator(
    session: AsyncSession, user_id: UUID, server_id: UUID
) -> Server:
    """Check membership before grants without disclosing inaccessible metadata.

    Callers supply the transaction discipline: a repeatable-read snapshot for a
    read, or the active-server fence for a save. Current ownership or explicit
    administrator is sufficient even without channel visibility or while muted;
    platform staff and other management grants provide no settings authority.
    """
    server = await repository.find_server_for_member(session, user_id, server_id)
    if server is None:
        raise HTTPException(status_code=404, detail="Server not found")
    is_owner, permissions = await repository.get_effective_permissions(session, server_id, user_id)
    if not is_owner and "administrator" not in permissions:
        raise HTTPException(status_code=403, detail="Missing required permission")
    return server


def settings_response(server: Server) -> ServerSettingsResponse:
    """Capture all settings together, retaining the independent lossless revision."""
    return ServerSettingsResponse(
        server_id=server.id,
        name=server.name,
        icon_url=server.icon_url,
        banner_url=server.banner_url,
        settings_version=str(server.settings_version),
    )


async def read_settings(
    session: AsyncSession, user_id: UUID, server_id: UUID
) -> ServerSettingsResponse:
    """Read authority and metadata in one snapshot and always release its resources.

    The read-only transaction rolls back after success, denial or cancellation.
    Its response is one observation, never authorization for a later save.
    """
    async with read_only_repeatable_read(session):
        server = await require_settings_administrator(session, user_id, server_id)
        return settings_response(server)


async def save_settings(
    session: AsyncSession, user_id: UUID, server_id: UUID, request: ServerSettingsRequest
) -> ServerSettingsResponse:
    """Reauthorize after the fence, reject stale edits, then commit once.

    The server lock serializes with permissions, ownership, membership and
    lifecycle writers. Refresh before policy reads so waiting cannot reuse old
    ORM state. Compare revision before no-op, including at bigint exhaustion.
    Request-session cleanup rolls back failed writes/commits; an interrupted
    commit can still have an unknown outcome and must be reconciled by a read.
    """
    server = await ordering_repository.lock_active_server(session, server_id)
    if server is None:
        raise HTTPException(status_code=404, detail="Server not found")
    await require_settings_administrator(session, user_id, server_id)
    if request.settings_version != str(server.settings_version):
        raise HTTPException(status_code=409, detail="Server settings version conflict")
    if request.name is not None and request.name != server.name:
        if server.settings_version == MAX_SETTINGS_VERSION:
            raise HTTPException(status_code=409, detail="Server settings version exhausted")
        await settings_repository.stage_name_change(session, server, request.name)
    response = settings_response(server)
    await session.commit()
    return response
