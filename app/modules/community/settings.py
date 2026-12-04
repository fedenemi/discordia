"""Authorize consistent settings reads and atomic server-fenced settings saves.

Gateway identity and navigation hints never reserve editing authority. Reads
use one snapshot; saves read fresh membership and grants after the shared root
lock, then commit settings and notification intent as one local operation.
"""

from uuid import UUID

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.action_log import log_action
from app.db.transactions import read_only_repeatable_read
from app.integrations.object_storage import (
    ServerIconStorage,
    ServerIconStorageUnavailableError,
    ValidatedServerIcon,
)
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
    session: AsyncSession,
    user_id: UUID,
    server_id: UUID,
    request: ServerSettingsRequest,
    *,
    icon: ValidatedServerIcon | None = None,
    banner: ValidatedServerIcon | None = None,
    storage: ServerIconStorage | None = None,
) -> ServerSettingsResponse:
    """Upload immutable replacements between two separately authorized transactions.

    Transport has validated the entire command and both files. Before external
    work release the precheck's lock and connection, retaining no authority lease.
    The final refreshed fence serializes with lifecycle, membership, ownership,
    and grant writers. Completed uploads may remain unreferenced after a failure;
    neither storage nor an uncertain commit acknowledgement is automatically retried.
    """
    uploads = {}
    if icon is not None or banner is not None:
        try:
            await _lock_settings(session, user_id, server_id, request)
        finally:
            await session.rollback()
        if storage is None:
            raise ServerIconStorageUnavailableError("Settings storage is unavailable")
        for kind, image in (("icon", icon), ("banner", banner)):
            if image is not None:
                uploads[kind] = await storage.upload(image)
    server = await _lock_settings(session, user_id, server_id, request)
    changed = _settings_change(server, request)
    if changed:
        await settings_repository.stage_settings_change(
            session,
            server,
            name=request.name if request.name is not None else server.name,
            icon_url=_image_reference(server.icon_url, request.icon_action, uploads.get("icon")),
            banner_url=_image_reference(
                server.banner_url, request.banner_action, uploads.get("banner")
            ),
        )
    response = settings_response(server)
    await session.commit()
    if changed:
        log_action("Server settings saved", server_id=server_id, actor_user_id=user_id)
    return response


def _image_reference(current: str | None, action: str, uploaded: str | None) -> str | None:
    """Resolve a transport-validated operation against the final locked state.

    Keep uses current persisted data, never a pre-upload snapshot. Only explicit
    remove clears a reference; a replacement URL comes from immutable storage,
    never from the client. Transport has already required its matching file.
    """
    if action == "keep":
        return current
    return uploaded if action == "replace" else None


def _settings_change(server: Server, request: ServerSettingsRequest) -> bool:
    """Recognize changes without turning keep or null removal into edit history.

    Replacement deliberately counts even for identical bytes because storage
    creates a fresh immutable URL. Callers check authority and revision before
    using this result for no-op or overflow policy; equal values never excuse a
    stale request. This compares metadata intent rather than provider bytes.
    """
    return (
        (request.name is not None and request.name != server.name)
        or request.icon_action == "replace"
        or request.banner_action == "replace"
        or (request.icon_action == "remove" and server.icon_url is not None)
        or (request.banner_action == "remove" and server.banner_url is not None)
    )


async def _lock_settings(
    session: AsyncSession, user_id: UUID, server_id: UUID, request: ServerSettingsRequest
) -> Server:
    """Refresh under the shared root fence before authority, revision, and overflow.

    A pre-upload success grants no future authority. Calling again after uploads
    prevents stale ORM state from restoring deleted references or overwriting a
    competing edit. Revision comparison precedes checked no-op even at exhaustion.
    """
    server = await ordering_repository.lock_active_server(session, server_id)
    if server is None:
        raise HTTPException(status_code=404, detail="Server not found")
    await require_settings_administrator(session, user_id, server_id)
    if request.settings_version != str(server.settings_version):
        raise HTTPException(status_code=409, detail="Server settings version conflict")
    if _settings_change(server, request) and server.settings_version == MAX_SETTINGS_VERSION:
        raise HTTPException(status_code=409, detail="Server settings version exhausted")
    return server
