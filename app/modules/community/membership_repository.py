"""Persist self-departure using Servers' existing membership and event schema.

The server row serializes cooperating writers across processes. Roles and mutes
cascade with the removed membership; retained ownership-transfer audit is cancelled
through its owning helper. The outbox stores the removed ID as data, so its event
can be retried after that membership row has disappeared.
"""

from datetime import datetime
from uuid import UUID

from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.community.live_events import record_membership_live_events
from app.modules.community.memberships import CurrentMembership
from app.modules.community.models import CommunityOutbox, Membership, Server
from app.modules.community.ownership_transfer_repository import cancel_pending_for_membership
from app.modules.community.server_metrics_repository import stage_membership_count


class SqlAlchemyMembershipRepository:
    """Use the caller's operation-scoped session; never own a global transaction."""

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def find_current(self, server_id: UUID, user_id: UUID) -> CurrentMembership | None:
        """Read incarnation and owner status in one current database statement.

        A suspended root remains eligible for voluntary departure. Deleted roots
        and other users' memberships stay invisible. The result is a snapshot;
        a departure calls this again after acquiring the common server lock.
        """
        row = (
            await self._session.execute(
                select(Server.id, Membership.id, Membership.id == Server.owner_membership_id)
                .join(Membership, Membership.server_id == Server.id)
                .where(
                    Server.id == server_id,
                    Server.deleted_at.is_(None),
                    Membership.user_id == user_id,
                )
            )
        ).one_or_none()
        return CurrentMembership(*row) if row is not None else None

    async def lock_server(self, server_id: UUID) -> bool:
        """Serialize with ownership, join, ban and deletion before resolving the actor.

        Only terminal roots are excluded: suspension restricts participation, not
        the right to leave. READ COMMITTED rechecks the root predicate after a wait;
        the subsequent membership query also sees the winning writer's commit.
        """
        return (
            await self._session.scalar(
                select(Server.id)
                .where(Server.id == server_id, Server.deleted_at.is_(None))
                .with_for_update()
            )
            is not None
        )

    async def remove_membership(
        self, server_id: UUID, user_id: UUID, membership_id: UUID, changed_at: datetime
    ) -> None:
        """Stage the authorized incarnation's departure without revoking invitations.

        The service holds the server lock and has rejected the owner. Cancel the
        exact pending transfer before deletion, retaining its audit. Foreign-key
        cascades remove roles and mutes; invitations and message history belong to
        different lifecycles. The daily membership snapshot shares this transaction;
        any later failure rolls back all these effects.
        """
        await cancel_pending_for_membership(
            self._session,
            server_id=server_id,
            membership_id=membership_id,
            resolved_at=changed_at,
        )
        await self._session.execute(
            delete(Membership).where(
                Membership.server_id == server_id,
                Membership.user_id == user_id,
                Membership.id == membership_id,
            )
        )
        await self._record_departure(server_id, user_id, membership_id, changed_at)
        await record_membership_live_events(
            self._session,
            server_id=server_id,
            user_id=user_id,
            membership_id=membership_id,
            present=False,
        )
        await stage_membership_count(self._session, server_id)

    async def _record_departure(
        self, server_id: UUID, user_id: UUID, membership_id: UUID, changed_at: datetime
    ) -> None:
        """Advance access once and retain the existing membership-removal contract.

        The stable outbox ID survives retries by the shared publisher. Notifications
        orders this event by version; Communications currently evicts all of this
        user's sockets. Neither consumer's completion is part of this transaction.
        """
        version = (
            await self._session.execute(
                update(Server)
                .where(Server.id == server_id)
                .values(access_version=Server.access_version + 1)
                .returning(Server.access_version)
            )
        ).scalar_one()
        self._session.add(
            CommunityOutbox(
                server_id=server_id,
                event_type="servers.membership_changed.v1",
                access_version=version,
                payload={
                    "server_id": str(server_id),
                    "user_id": str(user_id),
                    "membership_id": str(membership_id),
                    "present": False,
                    "access_version": version,
                    "actor_id": str(user_id),
                    "changed_at": changed_at.isoformat(),
                },
            )
        )

    async def commit(self) -> None:
        """Confirm state and publication intent together before HTTP success."""
        await self._session.commit()
