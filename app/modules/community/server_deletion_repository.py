"""Persist terminal server deletion and its owner acknowledgements.

The retained server row is a non-restorable audit root. Every operational child is
removed while its row lock is held, and the same transaction stores the stable event
and operation tombstone. Receipt updates lock only that tombstone and never touch a
consumer database.
"""

from datetime import UTC, datetime
from uuid import UUID, uuid4

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.community.models import (
    Category,
    Channel,
    ChannelDeletion,
    CommunityOutbox,
    ForbiddenWord,
    Invitation,
    MemberMute,
    Membership,
    MembershipRole,
    ModerationAuditEntry,
    ModerationReport,
    OwnershipTransfer,
    Role,
    RolePermission,
    Server,
    ServerBan,
    ServerDeletion,
    ServerFirstJoin,
    ServerMembershipDay,
)


class SqlAlchemyServerDeletionRepository:
    """Serialize deletion against cooperating writers through the server root lock.

    The staff and owner services share this one purge transaction. The lock does
    not reject suspension because staff may delete suspended communities; owner
    policy checks it after acquisition. Membership lookup is a scoped current
    fact, while requester recovery uses only the retained deletion operation.
    """

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def find_deletion(self, server_id: UUID) -> ServerDeletion | None:
        """Return retained terminal state for HTTP retries and operation status."""
        return await self._session.get(ServerDeletion, server_id)

    async def lock_active_server(self, server_id: UUID) -> Server | None:
        """Lock only a nondeleted root and refresh it after any concurrent wait."""
        return await self._session.scalar(
            select(Server)
            .where(Server.id == server_id, Server.deleted_at.is_(None))
            .with_for_update()
            .execution_options(populate_existing=True)
        )

    async def find_membership(self, server_id: UUID, user_id: UUID) -> Membership | None:
        """Resolve current membership after the caller acquires the server fence.

        Refresh identity-map state rather than authorizing a pre-lock snapshot.
        Cooperating membership and ownership writers use the same root lock, so
        this read stays authoritative until deletion commits or the session closes.
        """
        return await self._session.scalar(
            select(Membership)
            .where(Membership.server_id == server_id, Membership.user_id == user_id)
            .execution_options(populate_existing=True)
        )

    async def start_deletion(
        self, server: Server, actor_user_id: UUID, requested_at: datetime
    ) -> ServerDeletion:
        """Remove owned operational data and stage one stable event atomically.

        The caller already holds the active server lock. Clearing the owner/default
        references and setting ``deleted_at`` closes every active lookup before commit;
        writers that take the same fence either finish first and are purged here, or
        resume afterward and observe a terminal root. Both image references are
        cleared in this transaction, while immutable provider bytes are retained.
        The settings revision remains audit state rather than an access fence.
        """
        server_name = server.name
        server.access_version += 1
        server.deleted_at = requested_at
        server.deleted_by_user_id = actor_user_id
        server.owner_membership_id = None
        server.default_role_id = None
        server.icon_url = None
        server.banner_url = None
        await self._session.flush([server])

        await self._purge_owned_rows(server.id)
        deletion = self._stage_terminal_state(server, server_name, actor_user_id, requested_at)
        await self._session.flush()
        return deletion

    async def _purge_owned_rows(self, server_id: UUID) -> None:
        """Delete children in foreign-key order while preserving only terminal audit rows."""
        for model in (
            CommunityOutbox,
            ModerationAuditEntry,
            ServerFirstJoin,
            ServerMembershipDay,
            ChannelDeletion,
            ModerationReport,
            OwnershipTransfer,
            ServerBan,
            ForbiddenWord,
            MemberMute,
            Invitation,
            MembershipRole,
            Channel,
            Category,
        ):
            await self._session.execute(delete(model).where(model.server_id == server_id))
        role_ids = select(Role.id).where(Role.server_id == server_id)
        await self._session.execute(
            delete(RolePermission).where(RolePermission.role_id.in_(role_ids))
        )
        await self._session.execute(delete(Role).where(Role.server_id == server_id))
        await self._session.execute(delete(Membership).where(Membership.server_id == server_id))

    def _stage_terminal_state(
        self,
        server: Server,
        server_name: str,
        actor_user_id: UUID,
        requested_at: datetime,
    ) -> ServerDeletion:
        """Create the tombstone and event with one correlation identifier."""
        event_id = uuid4()
        deletion = ServerDeletion(
            server_id=server.id,
            deletion_event_id=event_id,
            server_name=server_name,
            requested_by_user_id=actor_user_id,
            access_version=server.access_version,
            requested_at=requested_at,
        )
        self._session.add(deletion)
        self._session.add(
            CommunityOutbox(
                id=event_id,
                server_id=server.id,
                event_type="servers.server_deleted.v1",
                access_version=server.access_version,
                payload={
                    "server_id": str(server.id),
                    "access_version": server.access_version,
                    "requested_by_user_id": str(actor_user_id),
                    "requested_at": requested_at.isoformat(),
                },
            )
        )
        return deletion

    async def commit(self) -> None:
        """Commit the fence, cleanup, audit row, and outbox intent together."""
        await self._session.commit()


async def record_server_purge_acknowledgement(
    session: AsyncSession,
    server_id: UUID,
    deletion_event_id: UUID,
    service: str,
) -> ServerDeletion:
    """Record one matching owner receipt and close only after both owners finish.

    The tombstone lock serializes duplicates and competing owner receipts. Correlation
    to both the retained operation and its exact outbox row prevents a stale or forged
    acknowledgement from closing another deletion. The surrounding consumer owns the
    transaction and acknowledges RabbitMQ only after it commits.
    """
    deletion = await session.scalar(
        select(ServerDeletion).where(ServerDeletion.server_id == server_id).with_for_update()
    )
    source = await session.get(CommunityOutbox, deletion_event_id)
    if (
        deletion is None
        or deletion.deletion_event_id != deletion_event_id
        or source is None
        or source.server_id != server_id
        or source.event_type != "servers.server_deleted.v1"
        or source.payload.get("server_id") != str(server_id)
        or service not in {"communications", "notifications"}
    ):
        raise ValueError("Acknowledgement does not match a committed server deletion")

    acknowledged_at = max(datetime.now(UTC), deletion.requested_at)
    if service == "communications" and deletion.communications_acknowledged_at is None:
        deletion.communications_acknowledged_at = acknowledged_at
    elif service == "notifications" and deletion.notifications_acknowledged_at is None:
        deletion.notifications_acknowledged_at = acknowledged_at
    if (
        deletion.communications_acknowledged_at is not None
        and deletion.notifications_acknowledged_at is not None
        and deletion.completed_at is None
    ):
        deletion.completed_at = max(
            acknowledged_at,
            deletion.communications_acknowledged_at,
            deletion.notifications_acknowledged_at,
        )
    await session.flush()
    return deletion
