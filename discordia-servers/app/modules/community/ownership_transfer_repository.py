"""Persist ownership proposals and atomic ownership transitions.

The adapter participates in the existing server-first mutation fence. It keeps
proposal audit, ownership, outgoing-role demotion, access-version advancement, and
the existing permission-invalidation intent in the caller's single transaction.
Transfer history stores stable user identities and a target membership incarnation;
current participant rows are re-resolved because departure must not erase history.
"""

from datetime import datetime
from uuid import UUID

from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.community.live_events import (
    SERVER_MEMBERS,
    record_server_live_event,
    record_user_live_event,
)
from app.modules.community.models import (
    CommunityOutbox,
    Membership,
    MembershipRole,
    OwnershipTransfer,
    Role,
    Server,
)
from app.modules.community.ownership_transfers import (
    OwnershipMember,
    OwnershipServer,
    OwnershipTransferDetails,
)


class SqlAlchemyOwnershipTransferRepository:
    """Implement one transfer workflow on the request-scoped database session.

    Callers lock the active server before any child state. The server fence orders
    proposals and resolution with bans, joins, and role writers; transfer row locks
    then protect retained status. Commit remains a service decision so rejection,
    cancellation, acceptance, versioning, roles, and outbox intent cannot become
    partially visible.
    """

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def lock_server(self, server_id: UUID) -> OwnershipServer | None:
        """Lock and refresh one active server before participant and transfer reads."""
        server = await self._session.scalar(
            select(Server)
            .where(
                Server.id == server_id,
                Server.suspended_at.is_(None),
                Server.deleted_at.is_(None),
            )
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if server is None:
            return None
        owner_user_id = await self._session.scalar(
            select(Membership.user_id).where(
                Membership.server_id == server.id,
                Membership.id == server.owner_membership_id,
            )
        )
        assert owner_user_id is not None
        return OwnershipServer(server.id, server.owner_membership_id, owner_user_id)

    async def find_member_by_user(self, server_id: UUID, user_id: UUID) -> OwnershipMember | None:
        """Resolve only the user's current membership inside the fenced server."""
        member = await self._session.scalar(
            select(Membership).where(
                Membership.server_id == server_id,
                Membership.user_id == user_id,
            )
        )
        return _member_details(member)

    async def find_member_by_id(
        self, server_id: UUID, membership_id: UUID
    ) -> OwnershipMember | None:
        """Resolve an exact current incarnation without crossing server scope."""
        member = await self._session.scalar(
            select(Membership).where(
                Membership.server_id == server_id,
                Membership.id == membership_id,
            )
        )
        return _member_details(member)

    async def find_pending(self, server_id: UUID) -> OwnershipTransferDetails | None:
        """Lock the sole pending proposal after the server-wide mutation fence."""
        transfer = await self._session.scalar(
            select(OwnershipTransfer)
            .where(
                OwnershipTransfer.server_id == server_id,
                OwnershipTransfer.status == "pending",
            )
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        return await self._details_with_source(transfer)

    async def find_transfer(
        self, server_id: UUID, transfer_id: UUID
    ) -> OwnershipTransferDetails | None:
        """Lock one retained same-server transfer for a terminal decision or replay."""
        transfer = await self._session.scalar(
            select(OwnershipTransfer)
            .where(
                OwnershipTransfer.server_id == server_id,
                OwnershipTransfer.id == transfer_id,
            )
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        return await self._details_with_source(transfer)

    async def insert_pending(
        self,
        *,
        server_id: UUID,
        from_user_id: UUID,
        target: OwnershipMember,
        created_at: datetime,
    ) -> OwnershipTransferDetails:
        """Insert audit under the server fence; the partial index remains a backstop."""
        transfer = OwnershipTransfer(
            server_id=server_id,
            from_user_id=from_user_id,
            to_user_id=target.user_id,
            target_membership_id=target.membership_id,
            status="pending",
            created_at=created_at,
        )
        self._session.add(transfer)
        await self._session.flush([transfer])
        source = await self.find_member_by_user(server_id, from_user_id)
        source_id = source.membership_id if source is not None else None
        await self._announce(transfer)
        return _transfer_details(transfer, source_id)

    async def _announce(self, transfer: OwnershipTransfer) -> None:
        """Tell only the outgoing owner and the candidate that the proposal changed.

        A pending transfer is private to its two participants, so the event is
        addressed to those users and names no other member. An accepted transfer
        also changes who owns the server, which every member's channel tree
        shows, so acceptance additionally announces a navigation change.
        """
        access_version = await self._session.scalar(
            select(Server.access_version).where(Server.id == transfer.server_id)
        )
        for user_id in (transfer.from_user_id, transfer.to_user_id):
            record_user_live_event(
                self._session,
                server_id=transfer.server_id,
                access_version=access_version,
                user_id=user_id,
                event="server.ownership_transfer.changed",
                data={"server_id": str(transfer.server_id)},
            )
        if transfer.status == "accepted":
            await record_server_live_event(
                self._session,
                transfer.server_id,
                SERVER_MEMBERS,
                "server.navigation.changed",
                {},
            )

    async def cancel_transfer(
        self, transfer: OwnershipTransferDetails, resolved_at: datetime
    ) -> OwnershipTransferDetails:
        """Retain a stale proposal as cancelled before reporting it non-actionable."""
        return await self._set_terminal(transfer, "cancelled", resolved_at)

    async def reject_transfer(
        self, transfer: OwnershipTransferDetails, resolved_at: datetime
    ) -> OwnershipTransferDetails:
        """Record rejection without changing ownership, roles, version, or outbox."""
        return await self._set_terminal(transfer, "rejected", resolved_at)

    async def accept_transfer(
        self,
        *,
        transfer: OwnershipTransferDetails,
        outgoing_owner_membership_id: UUID,
        actor_user_id: UUID,
        resolved_at: datetime,
    ) -> OwnershipTransferDetails:
        """Stage the complete ownership handoff and one server-scoped invalidation.

        The caller holds the active server and pending-transfer locks and has
        revalidated the exact target incarnation. The outgoing owner remains a member
        with the hierarchy-zero role while explicit higher roles are removed. The new
        owner keeps every existing assignment. Ownership, terminal audit, one version
        advance, and one outbox intent flush together; commit and later publication
        remain separate guarantees.
        """
        server = await self._session.scalar(
            select(Server).where(Server.id == transfer.server_id).with_for_update()
        )
        assert server is not None
        base_role_id = await self._base_role_id(transfer.server_id)
        await self._remove_outgoing_elevated_roles(transfer.server_id, outgoing_owner_membership_id)
        await self._ensure_base_role(
            transfer.server_id,
            outgoing_owner_membership_id,
            base_role_id,
            actor_user_id,
        )
        return await self._stage_acceptance(
            server,
            transfer,
            actor_user_id,
            resolved_at,
        )

    async def _stage_acceptance(
        self,
        server: Server,
        transfer: OwnershipTransferDetails,
        actor_user_id: UUID,
        resolved_at: datetime,
    ) -> OwnershipTransferDetails:
        """Flush ownership, terminal audit, version, and one event as a unit."""
        server.owner_membership_id = transfer.target_membership_id
        server.access_version += 1
        terminal = await self._set_terminal(transfer, "accepted", resolved_at)
        self._session.add(
            CommunityOutbox(
                server_id=server.id,
                event_type="servers.permissions_changed.v1",
                access_version=server.access_version,
                payload={
                    "server_id": str(server.id),
                    "access_version": server.access_version,
                    "actor_id": str(actor_user_id),
                    "changed_at": resolved_at.isoformat(),
                },
            )
        )
        await self._session.flush()
        return terminal

    async def commit(self) -> None:
        """Publish the transaction atomically to PostgreSQL, never to the broker."""
        await self._session.commit()

    async def _details_with_source(
        self, transfer: OwnershipTransfer | None
    ) -> OwnershipTransferDetails | None:
        """Recover the current source incarnation used to detect ownership drift."""
        if transfer is None:
            return None
        source = await self.find_member_by_user(transfer.server_id, transfer.from_user_id)
        source_id = source.membership_id if source is not None else None
        return _transfer_details(transfer, source_id)

    async def _set_terminal(
        self,
        transfer: OwnershipTransferDetails,
        status: str,
        resolved_at: datetime,
    ) -> OwnershipTransferDetails:
        """Change one locked pending row while retaining all participant audit."""
        updated = await self._session.scalar(
            update(OwnershipTransfer)
            .where(
                OwnershipTransfer.server_id == transfer.server_id,
                OwnershipTransfer.id == transfer.id,
                OwnershipTransfer.status == "pending",
            )
            .values(status=status, resolved_at=resolved_at)
            .returning(OwnershipTransfer)
            .execution_options(populate_existing=True)
        )
        assert updated is not None
        await self._session.flush()
        await self._announce(updated)
        return _transfer_details(updated, transfer.from_membership_id)

    async def _base_role_id(self, server_id: UUID) -> UUID:
        """Resolve the unique hierarchy-zero role preserved for the outgoing owner."""
        role_id = await self._session.scalar(
            select(Role.id).where(
                Role.server_id == server_id,
                Role.hierarchy_position == 0,
            )
        )
        assert role_id is not None
        return role_id

    async def _remove_outgoing_elevated_roles(self, server_id: UUID, membership_id: UUID) -> None:
        """Delete only explicit assignments above the base role in this server."""
        elevated_roles = select(Role.id).where(
            Role.server_id == server_id,
            Role.hierarchy_position > 0,
        )
        await self._session.execute(
            delete(MembershipRole).where(
                MembershipRole.server_id == server_id,
                MembershipRole.membership_id == membership_id,
                MembershipRole.role_id.in_(elevated_roles),
            )
        )

    async def _ensure_base_role(
        self,
        server_id: UUID,
        membership_id: UUID,
        role_id: UUID,
        actor_user_id: UUID,
    ) -> None:
        """Restore the base assignment if legacy or manual state omitted it."""
        existing = await self._session.scalar(
            select(MembershipRole.role_id).where(
                MembershipRole.server_id == server_id,
                MembershipRole.membership_id == membership_id,
                MembershipRole.role_id == role_id,
            )
        )
        if existing is None:
            self._session.add(
                MembershipRole(
                    server_id=server_id,
                    membership_id=membership_id,
                    role_id=role_id,
                    assigned_by_user_id=actor_user_id,
                )
            )


async def cancel_pending_for_membership(
    session: AsyncSession,
    *,
    server_id: UUID,
    membership_id: UUID,
    resolved_at: datetime,
) -> None:
    """Cancel the exact target's pending proposal before removing its membership.

    Ban and future departure workflows call this only after locking the server. The
    scoped set-based update cannot affect another community or a historical terminal
    row, and it shares the membership-removal transaction so acceptance observes one
    coherent winner.
    """
    await session.execute(
        update(OwnershipTransfer)
        .where(
            OwnershipTransfer.server_id == server_id,
            OwnershipTransfer.target_membership_id == membership_id,
            OwnershipTransfer.status == "pending",
        )
        .values(status="cancelled", resolved_at=resolved_at)
    )


def _member_details(member: Membership | None) -> OwnershipMember | None:
    """Detach the current identity pair from SQLAlchemy state."""
    if member is None:
        return None
    return OwnershipMember(member.id, member.user_id)


def _transfer_details(
    transfer: OwnershipTransfer,
    from_membership_id: UUID | None,
) -> OwnershipTransferDetails:
    """Detach retained audit while carrying the source incarnation when current."""
    return OwnershipTransferDetails(
        id=transfer.id,
        server_id=transfer.server_id,
        from_user_id=transfer.from_user_id,
        to_user_id=transfer.to_user_id,
        target_membership_id=transfer.target_membership_id,
        status=transfer.status,
        created_at=transfer.created_at,
        resolved_at=transfer.resolved_at,
        from_membership_id=from_membership_id,
    )
