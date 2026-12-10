"""Persist server suspension state, audit context, and versioned access-change events."""

from datetime import datetime
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.community.live_events import STAFF_SERVERS_CHANGED, record_staff_live_event
from app.modules.community.models import CommunityOutbox, Server
from app.modules.community.suspension import SuspensionMutation


class SqlAlchemyServerSuspensionRepository:
    """Apply a staff command under the shared server-first mutation lock order."""

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def set_suspension(
        self,
        *,
        server_id: UUID,
        actor_user_id: UUID,
        suspended: bool,
        reason: str | None,
        acted_at: datetime,
    ) -> SuspensionMutation | None:
        """Change state once, increment access_version once, and enqueue one event.

        Repeating the current state is deliberately a no-op: it does not change
        audit fields, create another event, or advance the access fence. Row locking
        serializes this command with invitation flows that also lock the server first.
        """
        server = await self._session.scalar(
            select(Server)
            .where(Server.id == server_id, Server.deleted_at.is_(None))
            .with_for_update()
        )
        if server is None:
            return None

        if (server.suspended_at is not None) == suspended:
            return SuspensionMutation(server=server, acted_at=acted_at, changed=False)

        if suspended:
            server.suspended_at = acted_at
            server.suspended_by_user_id = actor_user_id
            server.suspension_reason = reason
        else:
            server.suspended_at = None
            server.suspended_by_user_id = None
            server.suspension_reason = None
        server.access_version += 1
        self._session.add(
            CommunityOutbox(
                server_id=server.id,
                event_type="servers.access_changed.v1",
                access_version=server.access_version,
                payload={
                    "server_id": str(server.id),
                    "access_version": server.access_version,
                    "suspended": suspended,
                    "actor_user_id": str(actor_user_id),
                    "acted_at": acted_at.isoformat(),
                },
            )
        )
        # Other staff sessions see the new state without refreshing their directory.
        record_staff_live_event(
            self._session,
            server_id=server.id,
            access_version=server.access_version,
            event=STAFF_SERVERS_CHANGED,
            data={"server_id": str(server.id)},
        )
        await self._session.flush()
        return SuspensionMutation(server=server, acted_at=acted_at, changed=True)

    async def commit(self) -> None:
        """Commit the state and its transactional outbox intent together."""
        await self._session.commit()
