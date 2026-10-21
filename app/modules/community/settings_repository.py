"""Stage settings data and its notification intent in the caller's transaction.

The application service owns authorization, conflict and commit policy. This
adapter changes only the already-fenced server and appends its minimal outbox
intent; it never publishes or takes ownership of the transaction.
"""

from datetime import UTC, datetime

from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.community.community_events import SETTINGS_EVENT
from app.modules.community.models import CommunityOutbox, Server


async def stage_settings_change(
    session: AsyncSession,
    server: Server,
    *,
    name: str,
    icon_url: str | None,
    banner_url: str | None,
) -> None:
    """Flush all requested metadata and one intent, retaining independent access state.

    The caller holds the refreshed active-server fence and has checked current
    authority, revision and overflow. The common outbox access column retains
    the current access revision; only the payload versions metadata. A flush is
    not a commit, so a confirmed failed final commit rolls both writes back.
    Lost commit acknowledgement can instead leave the outcome unknown; callers
    must reconcile through a fresh read rather than automatically retrying.
    """
    server.name = name
    server.icon_url = icon_url
    server.banner_url = banner_url
    server.updated_at = datetime.now(UTC)
    server.settings_version += 1
    session.add(
        CommunityOutbox(
            server_id=server.id,
            event_type=SETTINGS_EVENT,
            access_version=server.access_version,
            payload={"server_id": str(server.id), "settings_version": str(server.settings_version)},
        )
    )
    await session.flush()
